/* 工作台请求在扩展页面执行，配置只从本地读取。每次网络尝试单独记账。 */
(function(root){
  'use strict';
  function endpoint(base){
    const url=new URL(base.trim());
    if(!['http:','https:'].includes(url.protocol)||url.search||url.hash||url.username||url.password) throw Error('请填写不带参数的接口地址');
    let path=url.href.replace(/\/+$/,'');
    if(/\/chat\/completions$/i.test(path)) return path;
    if(!/\/(v\d+[a-z0-9.-]*|openai)$/i.test(path)) path+='/v1';
    return path+'/chat/completions';
  }
  function headers(site){
    const result={'Content-Type':'application/json'};
    if(site.apiKey) result.Authorization='Bearer '+site.apiKey;
    return result;
  }
  async function models(site,signal){
    const res=await fetch(endpoint(site.baseUrl).replace(/chat\/completions$/,'models'),{headers:headers(site),credentials:'omit',
      signal:signal?AbortSignal.any([signal,AbortSignal.timeout(20000)]):AbortSignal.timeout(20000)});
    if(!res.ok) throw Error('模型列表不可用，可手动填写 · HTTP '+res.status);
    const json=await res.json();
    const list=Array.isArray(json)?json:json.data||json.models||[];
    return list.map(d=>typeof d==='string'?d:d?.id||d?.name).filter(Boolean);
  }
  /* 流式（SSE）和整段返回共用的结果收集器。思考型模型的思考内容单独收集。 */
  function collector(){
    const out={content:'',reasoning:'',finish:'',usage:null,returned:'',done:false,chunks:0};
    out.json=json=>{
      if(json.error) fail('接口异常 · '+brief(json.error.message||JSON.stringify(json.error)));
      const choice=json.choices?.[0];
      const part=choice?.delta||choice?.message||{};
      if(typeof part.content==='string') out.content+=part.content;
      const think=part.reasoning_content??part.reasoning;
      if(typeof think==='string') out.reasoning+=think;
      if(choice?.finish_reason) out.finish=choice.finish_reason;
      if(json.usage) out.usage=json.usage;
      if(json.model) out.returned=json.model;
    };
    out.line=raw=>{
      const line=raw.trim();
      if(!line.startsWith('data:')) return;
      const data=line.slice(5).trim();
      if(data==='[DONE]'){out.done=true;return;}
      let json;
      try{json=JSON.parse(data);}catch{return;}
      out.chunks++;
      out.json(json);
    };
    return out;
  }
  /* 只有真正收到正文或思考文字才算「有新内容」。中转站等上游时发的心跳（": PING" 之类）和空数据块不重置超时。 */
  async function readStream(response,out,arm,progress){
    const reader=response.body.getReader(), decoder=new TextDecoder();
    let buffer='', size=0;
    const grew=()=>{
      const now=out.content.length+out.reasoning.length;
      if(now>size){size=now;arm();progress?.();}
    };
    try{
      while(!out.done){
        const {value,done}=await reader.read();
        if(done) break;
        buffer+=decoder.decode(value,{stream:true});
        const lines=buffer.split(/\r?\n/);
        buffer=lines.pop();
        for(const line of lines){out.line(line);if(out.done) break;}
        grew();
      }
      if(!out.done&&buffer){out.line(buffer);grew();}
    }finally{
      if(out.done) reader.cancel().catch(()=>{});
    }
  }
  /* 接口拒绝某个可选参数时，去掉它再试。返回 true 表示已调整、应重试。 */
  function fallback(status,text,body,call){
    const bad=[400,422].includes(status);
    if(bad&&'temperature' in body&&/temperature/i.test(text)){delete body.temperature;call.error='接口要求默认温度';return true;}
    if(bad&&body.stream&&/\bstream/i.test(text)){delete body.stream;call.error='接口不支持流式，改用整段返回';return true;}
    if(bad&&'max_tokens' in body&&/max_tokens|max_completion|maximum.*tokens/i.test(text)){delete body.max_tokens;call.error='接口不接受输出上限，改用默认';return true;}
    if(body.response_format&&(/response_format|json_object|json_schema|json mode/i.test(text)||bad)){
      delete body.response_format;call.error='接口不支持 JSON 模式，改用文本';return true;
    }
    return false;
  }
  function charge(usage,model){
    if(![usage?.prompt_tokens,usage?.completion_tokens,model.inputPrice,model.outputPrice].every(Number.isFinite)) return null;
    return (usage.prompt_tokens*model.inputPrice+usage.completion_tokens*model.outputPrice)/1e6;
  }
  /* 我们自己判定的失败（不是网络断开），保留原文提示 */
  class ApiError extends Error{}
  const fail=message=>{throw new ApiError(message);};
  const brief=text=>String(text||'').replace(/\s+/g,' ').slice(0,160);
  const MAX_REQUEST_MS=10*60*1000;
  /* 一次对话请求。默认边写边传（流式）：模型每写一段就传回来，中转站不会因为长时间没动静把连接掐断（HTTP 524）。
     超时按「多久没收到新内容」计算，不按总时长。站点不支持流式、JSON 模式、温度或输出上限时，自动去掉对应参数重试。 */
  async function chat(site,model,messages,signal,log){
    const body={model:model.name,messages};
    if(Number.isFinite(model.temperature)) body.temperature=model.temperature;
    if(model.json!==false) body.response_format={type:'json_object'};
    if(model.stream!==false){body.stream=true;body.stream_options={include_usage:true};}
    if(Number(model.maxTokens)>0) body.max_tokens=Math.trunc(model.maxTokens);
    const idleMs=Math.max(15,Number(model.timeout)||90)*1000;
    let waited=false;
    for(let attempt=0;attempt<6;attempt++){
      signal.throwIfAborted();
      const start=Date.now();
      const call={at:start,model:model.name,format:body.response_format?'JSON':'文本',mode:body.stream?'流式':'整段'};
      log.push(call);
      const idle=new AbortController(), total=new AbortController();
      let timer;
      const arm=()=>{clearTimeout(timer);timer=setTimeout(()=>idle.abort(),idleMs);};
      arm();
      /* 总时长上限：模型一直在写也最多等这么久，防止无限挂着 */
      const cap=setTimeout(()=>total.abort(),MAX_REQUEST_MS);
      try{
        const response=await fetch(endpoint(site.baseUrl),{method:'POST',headers:headers(site),body:JSON.stringify(body),credentials:'omit',signal:AbortSignal.any([idle.signal,total.signal,signal])});
        call.http=response.status;
        arm();
        if(!response.ok){
          const text=await response.text();
          if(body.stream_options&&[400,422].includes(response.status)&&/stream_options|include_usage/i.test(text)){
            delete body.stream_options;call.error='接口不接受用量统计参数，已去掉';continue;
          }
          if(fallback(response.status,text,body,call)) continue;
          const quota=/insufficient_quota|balance|余额|额度|credit/i.test(text);
          if(response.status===429&&!quota&&!waited){
            const wait=Number(response.headers.get('Retry-After')||3);
            if(wait>=0&&wait<=30){
              waited=true;call.error='限流，等待重试';
              await new Promise(resolve=>setTimeout(resolve,wait*1000));
              continue;
            }
          }
          const message=quota?'额度不足':({401:'认证失败',403:'访问被拒',404:'地址或模型不存在',408:'服务商超时',429:'站点限流',502:'服务商网关异常',503:'服务商暂不可用',504:'服务商超时',524:'服务商等待超时'})[response.status]||'接口异常';
          fail(message+' · HTTP '+response.status+(text?' · '+brief(text):''));
        }
        const out=collector();
        const type=response.headers.get('content-type')||'';
        if(/event-stream/i.test(type)){
          call.streamed=true;
          /* 边收边记，供页面实时显示已收到多少字 */
          await readStream(response,out,arm,()=>{
            if(call.first==null) call.first=Date.now()-start;
            call.chars=out.content.length;
            if(out.reasoning) call.reasoning=out.reasoning.length;
          });
        }else{
          const text=await response.text();
          call.first=Date.now()-start;
          if(/^\s*data:/.test(text)){call.buffered=true;text.split(/\r?\n/).forEach(out.line);}
          else{
            let json;
            try{json=JSON.parse(text);}catch{fail('接口响应格式异常 · '+brief(text));}
            out.json(json);
          }
        }
        call.returned=out.returned;
        call.finish=out.finish;
        call.usage=out.usage?{prompt_tokens:out.usage.prompt_tokens,completion_tokens:out.usage.completion_tokens,total_tokens:out.usage.total_tokens}:null;
        call.cost=charge(call.usage,model);
        call.chars=out.content.length;
        if(out.reasoning) call.reasoning=out.reasoning.length;
        if(['length','max_tokens'].includes(call.finish)) fail('输出未完整结束，太长被截断 · '+call.finish+' · 可调小每批商品数');
        if(call.finish==='content_filter') fail('答复被服务商内容审核拦截');
        /* 思考型模型：正文里夹着 <think>…</think> 时去掉；正文为空时到思考内容里找 JSON */
        let content=out.content.replace(/<think>[\s\S]*?<\/think>/gi,'').trim();
        if(!content&&out.reasoning.includes('{')){content=out.reasoning;call.note='正式答复为空，改用思考内容';}
        if(!content) fail(out.reasoning?'只返回了思考内容，没有最终答复':'缺少最终答复');
        return content;
      }catch(error){
        call.error=signal.aborted?'已取消':total.signal.aborted?`请求超过 ${MAX_REQUEST_MS/60000} 分钟仍未写完，已自动停止 · 可调小每批商品数`
          :idle.signal.aborted?`请求超时 · ${idleMs/1000} 秒没有收到新内容`+(call.http?'（连接还在，但模型没再写出文字）':'')
          :error instanceof ApiError?error.message:call.http?'连接中途断开':'网络中断';
        /* 没收到响应，或响应写到一半断了，服务商可能已经计费 */
        if(!call.http||!(error instanceof ApiError)&&!signal.aborted) call.unknown=true;
        throw Error(call.error);
      }finally{clearTimeout(timer);clearTimeout(cap);call.elapsed=Date.now()-start;}
    }
    throw Error('参数兼容重试已达上限');
  }
  const api={endpoint,chat,models,charge};
  if(typeof module!=='undefined') module.exports=api;
  else root.__modelApi=api;
})(globalThis);
