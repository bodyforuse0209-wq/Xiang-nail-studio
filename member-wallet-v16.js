const PATH='/api/member-wallet-v16';
const money=n=>'NT$ '+Number(n??0).toLocaleString('zh-TW');
const categories={topup:'儲值入帳',debit:'結帳扣抵',refund:'取消消費／退回儲值',adjust:'調整本金'};
export function walletPanel(root,{uid,customerId,token,legacy=[]}){
 let stopped=false,state=null,pending=null,busy=false;
 const key='xiang-wallet-pending-v16:'+uid, allMethods=['現金','轉帳','信用卡','LINE Pay','其他'];
 const $=id=>root.querySelector('[data-w="'+id+'"]');
 const hideLegacy=hide=>legacy.forEach(e=>e.hidden=hide);
 hideLegacy(false);
 root.innerHTML=`<div class="xc" data-w="panel" hidden><h3>會員錢包</h3>
 <p data-w="role"></p><p data-w="balance" class="big"></p>
 <form data-w="form"><label>操作<select data-w="kind"></select></label>
 <label data-show="topup debit adjust"><span data-w="amountLabel"></span><input data-w="amount" type="number" min="1" max="10000000" step="1" inputmode="numeric" required></label>
 <label data-show="topup">贈金<input data-w="bonus" type="number" min="0" max="10000000" step="1" inputmode="numeric" value="0" required></label>
 <label data-show="topup debit">收款方式<select data-w="method">${allMethods.map(x=>'<option>'+x+'</option>').join('')}</select></label>
 <label data-show="debit">儲值扣抵金額<input data-w="used" type="number" min="1" max="10000000" step="1" inputmode="numeric" required></label>
 <label data-show="debit">結帳單號<input data-w="orderRef" maxlength="96" required placeholder="同一張單請使用相同編號"></label>
 <label data-show="refund">原扣抵單<select data-w="target" required></select></label>
 <label data-show="adjust">調整方向<select data-w="direction"><option value="plus">增加本金</option><option value="minus">扣減本金</option></select></label>
 <label>備註（退款／調整必填）<input data-w="note" maxlength="120"></label>
 <p data-w="split"></p><button type="submit" data-w="submit" disabled>核對並送出</button>
 </form><button type="button" data-w="refresh" class="alt">刷新餘額</button>
 <p data-w="status" role="status"></p>
 <details data-w="audit" hidden><summary>最近 60 筆會員交易</summary><ol data-w="history"></ol></details></div>`;
 const panel=$('panel'), form=$('form'),kind=$('kind'),status=$('status'),submit=$('submit');
 const set=(k,v)=>{$(k).textContent=v};
 const stop=()=>{stopped=true;root.replaceChildren();hideLegacy(false)};
 function readPending(){
   try{const v=localStorage.getItem(key);return v?JSON.parse(v):null}catch{return null}
 }
 function lock(){
  if(stopped)return;
  for(const e of form.elements)if(e!==submit)e.disabled=busy||Boolean(pending)||Boolean(e.closest('[hidden]'));
  submit.disabled=busy||!state||Boolean(pending&&pending.customerId!==customerId);
  submit.formNoValidate=Boolean(pending);
  submit.textContent=pending?'確認前一筆交易':'核對並送出';
  $('refresh').disabled=busy;
 }
 function toggle(){
  if(stopped)return;
  const name=kind.value;
  set('amountLabel',name==='debit'?'服務總額':name==='adjust'?'調整金額':'實收本金');
  for(const el of root.querySelectorAll('[data-show]'))el.hidden=!el.dataset.show.split(' ').includes(name);
  $('note').required=['refund','adjust'].includes(name);
  const total=$('amount').valueAsNumber,used=$('used').valueAsNumber;
  set('split',name==='debit'&&used>0&&total>=used?'儲值扣 '+money(used)+'；另外收 '+money(total-used)+'。先使用贈金。':'');
  lock();
 }
 async function request(url,params={}){
  const idToken=await token();
  if(stopped||!idToken)throw Error('請先登入');
  const r=await fetch(url,{...params,headers:{...params.headers,authorization:'Bearer '+idToken},cache:'no-store',signal:AbortSignal.timeout(15000)});
  let payload;try{payload=await r.json()}catch{throw Error('錢包服務暫時無法確認')}
  if(!r.ok){let e=Error(payload.error||'錢包服務暫時無法確認');e.status=r.status;throw e;}
  return payload;
 }
 function render(data){
  const saved=kind.value;
  const owner=data.role==='owner', kinds=owner?Object.keys(categories):['topup','debit'];
  kind.replaceChildren(...kinds.map(id=>new Option(categories[id],id)));
  if(kinds.includes(saved))kind.value=saved;
  set('role',owner?'店主｜可儲值、扣抵、退款與調整本金':'員工｜可儲值與扣抵，退款請找店主');
  set('balance',money(data.balance.principal+data.balance.bonus)+'（本金 '+money(data.balance.principal)+'／贈金 '+money(data.balance.bonus)+'）');
  const history=Array.isArray(data.history)?data.history:[];
  $('audit').hidden=!owner;
  const refunded=new Set(history.filter(x=>x.kind==='refund').map(x=>x.originalRef));
  $('target').replaceChildren(new Option('選原扣抵單',''),...history.filter(x=>x.kind==='debit'&&!refunded.has(x.ref)).map(x=>new Option((x.orderRef||x.ref)+'｜'+money(x.sale),x.ref)));
  $('history').replaceChildren(...history.map(row=>{
   const li=document.createElement('li');
   const time=row.createdAt?new Date(row.createdAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}):'';
   li.textContent=[time,categories[row.kind],row.orderRef||row.ref,'本金 '+money(row.dp),'贈金 '+money(row.db),'餘額 '+money(row.p+row.b),'人員 '+row.operatorRole+'／'+row.operatorUid,row.note].filter(Boolean).join('｜');return li;
  }));
  if(!history.length&&owner){const li=document.createElement('li');li.textContent='沒有 V16 交易紀錄';$('history').append(li)}
  toggle();
 }
 async function refresh(){
  try{
   state=await request(PATH+'?customerId='+encodeURIComponent(customerId));
   if(stopped)return;
   panel.hidden=false;hideLegacy(true);render(state);
   if(pending&&pending.customerId!==customerId)set('status','這台裝置有另一位會員的未確認交易，請先回原會員確認，不要重開單。');
   else if(pending)set('status','有一筆尚未確認，請使用原交易編號查詢，不要重開單。');
  }catch(e){
   if(stopped)return;
   state=null;
   if(!panel.hidden)set('status',e.message);
  }finally{lock()}
 }
 form.addEventListener('submit',async e=>{
  e.preventDefault();if(stopped||busy||!state||Boolean(pending&&pending.customerId!==customerId))return;
  if(!pending){
   const name=kind.value,p={customerId,kind:name,ref:crypto.randomUUID(),note:$('note').value.trim()};
   if(name!=='refund')p.amount=$('amount').valueAsNumber;
   if(name==='topup')Object.assign(p,{bonus:$('bonus').valueAsNumber,method:$('method').value});
   if(name==='debit')Object.assign(p,{used:$('used').valueAsNumber,method:$('method').value,orderRef:$('orderRef').value.trim()});
   if(name==='refund')p.target=$('target').value;
   if(name==='adjust')p.direction=$('direction').value;
   const detail=name==='refund'?$('target').selectedOptions[0]?.text:money(p.amount);
   if(!confirm('會員：'+state.customer.name+'\n'+categories[name]+'：'+detail+'\n請核對後確認。'))return;
   try{localStorage.setItem(key,JSON.stringify(p))}catch{set('status','這台裝置無法保存交易編號，未送出。');return}
   pending=p;
  }
  busy=true;lock();set('status','正在確認交易…');
  try{
   const d=await request(PATH,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(pending)});
   localStorage.removeItem(key);pending=null;
   if(stopped)return;
   const row=d.transaction;
   form.reset();await refresh();if(stopped)return;
   set('status',(d.duplicate?'這筆已處理，沒有重複入帳：':'已入帳：')+row.ref+
     (row.kind==='refund'&&row.external<0?'。另有 '+money(-row.external)+' 請用原付款方式手動退回。':''));
  }catch(error){
   if([400,403,404,409,415,422].includes(error.status)){localStorage.removeItem(key);pending=null}
   if(!stopped)set('status',error.message+(pending?'。保留原單，請按「確認前一筆交易」。':''));
  }finally{busy=false;toggle()}
 });
 form.addEventListener('input',toggle);kind.addEventListener('change',toggle);
 $('refresh').onclick=()=>refresh();
 pending=readPending();refresh();
 return stop;
}
