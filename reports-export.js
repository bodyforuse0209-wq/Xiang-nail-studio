const MAX=10000000;
const positive=(v,upper)=>{
 if(typeof v!=='number'&&(typeof v!=='string'||!/^\d+(?:\.\d+)?$/.test(v.trim())))return null;
 const x=Number(v);return Number.isFinite(x)&&x>=0&&x<=upper?x:null;
};
const cents=v=>{const x=positive(v,MAX);return x!==null&&Number.isSafeInteger(x)?x:null};
const filled=x=>x!==undefined&&x!==null&&x!=='';
const round2=x=>Math.round(x*100)/100;
const G={men:'男士',women:'女士'},A={hand:'手部',foot:'足部',both:'手＋足',none:'非手足'};
function cell(value){
 if(typeof value==='number'&&Number.isFinite(value))return String(value);
 let s=String(value??'');
 // Protect text from becoming a spreadsheet formula without corrupting numeric cells.
 if(/^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]/u.test(s)||/^[\t\r\n]/.test(s))s="'"+s;
 return '"'+s.replaceAll('"','""')+'"';
}
export function reportView(r){
 const paid=r.status==='已結帳',pending=r.status==='待結帳';
 const amount=cents(r.amount),original=cents(r.original),discount=cents(r.discount);
 const savedRate=positive(r.commissionRate,100),savedCommission=cents(r.commissionAmount),savedCompany=cents(r.storeAmount);
 let rate=savedRate,commission=null,company=null,source='',review=false, estimate=false;
 if(amount===null){source='成交金額缺失或無效，請核對';review=true;}
 else if(!paid){source=pending?'待結帳，不列入分成':'非已結帳或待結帳，不計入';review=!pending;}
 else if(savedCommission!==null&&savedCommission<=amount){
  commission=savedCommission;
  company=amount-commission;
  source='歷史已存抽成';
  if((savedRate!==null&&Math.round(amount*savedRate/100)!==savedCommission)||(filled(r.commissionRate)&&savedRate===null)){
   source+='；金額與比例不同，依已存金額';review=true;
  }
  if(filled(r.storeAmount)&&savedCompany!==company){
   source+='；原公司分成與實收不符，依實收減抽成列示';review=true;
  }
 }else if(filled(r.commissionAmount)){
  source='已存抽成無效，未計分成';review=true;
 }else if(filled(r.commissionRate)&&savedRate===null){
  source='已存比例無效，未計分成';review=true;
 }else{
  rate=savedRate??40;
  commission=Math.round(amount*rate/100); company=amount-commission;
  estimate=true;source=savedRate===null?'舊單缺抽成資料，依原預設 40% 試算':'舊單缺抽成金額，依本筆已存比例試算';
 }
 if(paid&&amount!==null&&(original===null||discount===null)){source+='；原價或折讓缺值';review=true;}
 if(paid&&amount!==null&&original!==null&&discount!==null&&amount!==original-discount){
  source+='；成交金額與原價扣折讓不同，實收依原紀錄';
 }
 return {record:r,amount,original,discount,rate,commission,company,source,review,estimate,paid,pending};
}
export function buildReportCsv(input,{owner=false,uid='',month='',scope='',demo=false}={}){
 const chosen=input.filter(r=>(owner||(uid&&r.artistUid===uid))&&(!month||String(r.date??'').startsWith(month+'-'))).slice().sort((a,b)=>String(b.date||'').localeCompare(String(a.date||''))||String(b.id||'').localeCompare(String(a.id||'')));
 const stats=chosen.map(reportView);
 const cols=[
  ['type','列別'],['scope','報表範圍'],['month','月份'],['date','服務日期'],['name','員工'],
  ['status','收款狀態'],['id','原紀錄編號'],['client','客戶稱呼'],['gender','客戶類別'],['areas','區域'],
  ['service','服務項目'],['design','施作明細'],['payment','付款方式'],['settled','月結狀態'],
  ['count','總筆數'],['paid','已結帳筆數'],['pending','待結帳筆數'],['other','其他狀態筆數'],
  ['original','已結帳原價_NT$'],['discount','已結帳折讓_NT$'],['amount','已實收_NT$'],['due','待收金額_NT$'],
  ['rate','員工抽成率_%'],['commission','員工應計抽成_NT$'],
  ...(owner?[['company','公司分成_NT$（未扣成本）'],['companyRate','公司分成率_%']]:[]),
  ['counted','已列抽成筆數'],['estimate','舊單試算筆數'],['review','需核對筆數'],
  ['rowOriginal','登錄原價_NT$'],['rowDiscount','登錄折讓_NT$'],
  ['basis','計算依據／核對事項'],['note','備註']
 ];
 function aggregate(rows){
  const paid=rows.filter(x=>x.paid),part=paid.filter(x=>x.commission!==null), ratedSales=part.reduce((s,x)=>s+x.amount,0);
  const sum=(items,k)=>items.reduce((s,x)=>s+(x[k]??0),0);
  const partial=paid.length!==part.length;
  const total=sum(part,'commission'),comp=sum(part,'company');
  return {count:rows.length,paid:paid.length,pending:rows.filter(x=>x.pending).length,other:rows.filter(x=>!x.paid&&!x.pending).length,
   original:sum(paid,'original'),discount:sum(paid,'discount'),amount:sum(paid,'amount'),due:sum(rows.filter(x=>x.pending),'amount'),
   commission:partial&&!part.length?null:total,company:partial&&!part.length?null:comp,
   rate:ratedSales?round2(total/ratedSales*100):null,companyRate:ratedSales?round2(comp/ratedSales*100):null,counted:part.length,
   estimate:rows.filter(x=>x.estimate).length,review:rows.filter(x=>x.review).length,
   basis:'只加總已結帳；比率按有抽成的實收加權；不含儲值入帳及分項抽成試算'+
   (partial?'；部分已結帳單未列抽成，金額不宜直接結薪':'')+(rows.some(x=>x.estimate)?'；含已標註的舊單試算':'')};
 }
 const groups=new Map();
 for(const x of stats){
  const r=x.record, key=r.artistUid?'uid:'+r.artistUid:'legacy:'+(r.artist||'未記名');
  if(!groups.has(key))groups.set(key,{name:r.artist||'未記名',uid:r.artistUid||'',rows:[]});
  groups.get(key).rows.push(x);
 }
 const label=(demo?'展示資料｜':'')+scope;
 const out=[{type:owner?'範圍總計':'個人總計',scope:label,month,...aggregate(stats)}];
 const people=[...groups.values()];
 const duplicateNames=new Set(people.filter(x=>people.some(y=>y!==x&&y.name===x.name)).map(x=>x.name));
 for(const g of people.sort((x,y)=>x.name.localeCompare(y.name,'zh-Hant'))){
  const agg=aggregate(g.rows);
  out.push({type:'員工小計',scope:label,month,name:g.name+(duplicateNames.has(g.name)&&g.uid?'（編號尾碼 '+g.uid.slice(-6)+'）':''),...agg,
   basis:agg.basis+(g.uid?'':'；舊單無員工編號，依名稱暫分組')});
 }
 for(const x of stats){
  const r=x.record;
  out.push({type:'逐筆紀錄',scope:label,month:String(r.date??'').slice(0,7),date:r.date,name:r.artist||'未記名',status:r.status,id:r.id,client:r.client,gender:G[r.gender]||r.gender,areas:A[r.areas]||r.areas,service:r.service,design:r.design,payment:r.payment,settled:r.settlementLocked===true?'已鎖定':'未鎖定',
   amount:x.paid?x.amount:null,due:x.pending?x.amount:null,rate:x.paid?x.rate:null,commission:x.commission,company:x.company,companyRate:x.amount&&x.company!==null?round2(x.company/x.amount*100):null,
   rowOriginal:x.original,rowDiscount:x.discount,estimate:x.estimate?1:0,review:x.review?1:0,basis:x.source,note:r.note});
 }
 return '\ufeff'+[cols.map(([,h])=>h).map(cell).join(','),...out.map(r=>cols.map(([key])=>cell(r[key])).join(','))].join('\r\n');
}
