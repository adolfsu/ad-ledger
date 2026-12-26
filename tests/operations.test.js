const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../extension/ai-core');
const ops = require('../extension/operations');
const end = '2026-12-14';
function row(day, profit, shop = '甲', id = 'x', amount = 100, ad = 10) {
  return {店铺名称: shop, 店铺款式编码: id, 日期: ops.shift(end, day), '利润-经营利润': profit,
    '商品销售数据-商品销售金额(扣退)': amount, '利润-其中：推广费': ad};
}
const week = values => values.map((v,i) => row(i+1-values.length, v));
const inspect = (rows, opts = {}) => core.buildLinkDigests(rows, [], [], {daily:true, today:'2026-12-15', ...opts}).digests[0];

test('跨店同编号、同店合法多行和待办隔离', () => {
  const rows = [row(0,-20),row(0,-30),row(0,80,'乙')];
  const {digests} = core.buildLinkDigests(rows,[],[{shop:'乙',linkId:'x'}]);
  assert.deepEqual(digests.map(d => d.totalProfit),[-50,80]);
  assert.equal(digests[0].pendingPlans.length,0);
  assert.equal(digests[1].pendingPlans.length,1);
  assert.equal(inspect(rows,{shops:['甲']}).productKey,digests[0].productKey);
});
test('未投放和推广费缺失时仍保留已知利润', () => {
  const d = inspect([row(0,'-80','甲','x',0,0),row(-1,'￥1,230.50','甲','x',100,'')]);
  assert.equal(d.totalProfit,1150.5);
  assert.equal(d.ops.yesterday,-80);
  assert.equal(d.totalAd,null);
  assert.notEqual(d.localCategory,'ignore');
});
test('历史大亏已恢复，盈利减少单独识别', () => {
  const d = inspect(week([-40,20,20,20,20,20,20]));
  assert.equal(d.hitFlags.includes('big_loss_1d'),false);
  const fall = inspect(week([33,33,33,33,33,33,32.44,16,16,16,16,16,16,16.05]));
  assert.equal(fall.ops.delta,-118.39);
});
test('昨日缺行，保留持续小亏，稀疏成交不判断崖下跌', () => {
  const rows = week([-5,-5,-5,5.71,-5,-5,0]);
  rows[6] = row(0,1,'乙','y');
  const d = inspect(rows);
  assert.equal(d.ops.yesterday,null);
  assert.equal(d.ops.periods[7].profit,-19.29);
  assert.equal(d.ops.persistent,true);
  assert.equal(d.covers7d,false);
  assert.notEqual(inspect([...rows.slice(0,3),...week([1,1,1,1,1,1,1]).map(r=>({...r,店铺名称:'乙',店铺款式编码:'y'}))]).trend,'cliff_drop');
});
test('新品按全表判断，第15天和第16天、短报表、人工指定', () => {
  const base = week(Array(30).fill(1)).map(r=>({...r,店铺款式编码:'other'}));
  const target = days => core.buildLinkDigests([...base,row(-days+1,2),row(0,1)],[],[]).digests.find(d=>d.linkId==='x');
  assert.equal(target(15).ops.stage,'新品');
  assert.equal(target(16).ops.stage,'老品');
  assert.equal(inspect(week([1,1])).ops.stage,'老品');
  const key=target(15).productKey;
  assert.equal(inspect([row(0,1)],{memory:{[key]:{stage:'新品'}}}).ops.stage,'新品');
});
test('四个新老品运营案例',()=>{
  for(const [amount,loss,fresh,old] of [[5000,80,'新品暂留观察','尽快核查'],[100,50,'核查新品亏损','尽快核查'],[0,30,'核查成交、退款与消耗','结合近期表现核查'],[2000,100,'新品暂留观察','尽快核查']]){
    const p={amount,profit:-loss};
    assert.equal(ops.guidance('新品',p),fresh);
    assert.equal(ops.guidance('老品',p),old);
  }
});
test('店铺编码优先，保留调整归属和缺编码金额，退款与科目明细不重复扣除',()=>{
  const data={...row(0,791.29,'淘宝-甲','x',2202.2,170),店铺编码:'12','利润-毛利额':1209.11,'订单费用-快递费（自动匹配）':198,
    '订单费用-人工维护':17.6,'订单费用-账单费用（自动匹配）':32.22,'60020401快递费用':198,'退款合计-退款金额合计':4};
  const same={...data,店铺名称:'淘宝-新名称'};
  assert.equal(ops.rowKey(data),ops.rowKey(same));
  const {scope,digests}=core.buildLinkDigests([data,row(0,-1.8,'甲','')],[],[{shop:'甲',platform:'淘宝',linkId:'x'}]);
  assert.equal(digests[0].pendingPlans.length,1);
  assert.equal(digests[0].ops.daily[0].residual,0);
  assert.equal(scope.unassignedProfit,-1.8);
});
test('退款抵消不视为零订单，真实单日消耗可回查',()=>{
  const refunded={...row(0,-35,'甲','x',0,35),'支付订单数（次数）':2,'退款合计-退款金额合计':100};
  assert.notEqual(inspect([refunded]).localCategory,'stop');
  const data=week([5,-56.94,5,5,5,4.65,0]);
  data[1]=row(-5,-56.94,'甲','x',0,56.94);data[6]=row(0,1,'乙','y');
  const d=inspect(data);
  assert.equal(d.totalProfit,-32.29);assert.equal(d.ops.worst.date,'2026-12-09');
  assert.equal(ops.round(d.totalProfit-d.ops.worst.prof),24.65);
});
