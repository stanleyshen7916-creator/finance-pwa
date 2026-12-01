// 一句話記帳解析器測試：node dev/nl-parse.test.mjs，應為 20 pass / 0 fail
import { parse } from '../nl-parse.js';
const names=[['餐飲','expense'],['交通','expense'],['居家','expense'],['老婆零用錢','expense'],['兒子餐費','expense'],['兒子零用錢','expense'],['其他支出','expense'],['薪資','income'],['其他收入','income']];
const cats=names.map(([n,k],i)=>({id:'c'+i,name:n,kind:k})); const nm=id=>cats.find(c=>c.id===id)?.name??'未分類';
const today=new Date(2026,11,1);
const cases=[
 ['買菜 90元', [['expense',90,'2026-12-01','餐飲']]],
 ['買菜九十元', [['expense',90,'2026-12-01','餐飲']]],
 ['昨天 加油 1,200', [['expense',1200,'2026-11-30','交通']]],
 ['買菜90 停車30', [['expense',90,'2026-12-01','餐飲'],['expense',30,'2026-12-01','交通']]],
 ['兒子午餐 80', [['expense',80,'2026-12-01','兒子餐費']]],
 ['老婆零用錢 5000', [['expense',5000,'2026-12-01','老婆零用錢']]],
 ['給兒子零用錢 500', [['expense',500,'2026-12-01','兒子零用錢']]],
 ['薪水 52000', [['income',52000,'2026-12-01','薪資']]],
 ['11/28 晚餐 350', [['expense',350,'2026-11-28','餐飲']]],
 ['12月25日 電影 600', [['expense',600,'2025-12-25','未分類']]],
 ['前天 修水管 一千五', [['expense',1500,'2026-11-29','居家']]],
 ['神秘東西 77', [['expense',77,'2026-12-01','未分類']]],
 ['一百零五 早餐', [['expense',105,'2026-12-01','餐飲']]], ['90 買菜，50 停車', [['expense',90,'2026-12-01','餐飲'],['expense',50,'2026-12-01','交通']]],
 ['早餐 一百零五', [['expense',105,'2026-12-01','餐飲']]],
 // 12/1 desktop：店名／品名裡的數字不能被拆成另一筆（7-11、iPhone15、全家2號店、E2E）
 ['7-11 咖啡 65', [['expense',65,'2026-12-01','餐飲']]],
 ['iPhone15 手機殼 390', [['expense',390,'2026-12-01','未分類']]],
 ['全家2號店 飲料 45', [['expense',45,'2026-12-01','餐飲']]],
 ['11/15 E2E午餐 120', [['expense',120,'2026-11-15','餐飲']]],
];
let ok=0,bad=0;
for (const [t,exp] of cases){const got=parse(t,{cats,today}).map(i=>[i.kind,i.amount,i.date,nm(i.categoryId)]);
 const pass=JSON.stringify(got)===JSON.stringify(exp); pass?ok++:bad++; if(!pass)console.log('FAIL',t,JSON.stringify(got));}
// 規則優先
const r=parse('買菜 90',{cats,today,rules:[{keyword:'買菜',category_id:'c2'}]}); (nm(r[0].categoryId)==='居家')?ok++:(bad++,console.log('FAIL rule'));
console.log(ok+' pass / '+bad+' fail');
