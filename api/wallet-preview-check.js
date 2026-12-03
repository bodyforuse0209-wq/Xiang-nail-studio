const project='xiang-beauty-wallet-test',branch='wallet-v16-staff-preview',webKey='AIzaSyBYTTAVg69HSLwJPsOC0s7IWwgB380NNQ4';
const html=`<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>香香村｜儲值測試連線自檢</title>
<style>body{font:16px/1.65 system-ui;margin:32px auto;padding:0 18px;max-width:520px;background:#f8f5ee;color:#382d26}form{padding:16px;background:#fff;border:1px solid #ddd2c5;border-radius:14px}label,input{display:block}label{margin-bottom:10px}input,button{box-sizing:border-box;min-height:44px;font:inherit;margin-top:4px;padding:8px;border:1px solid #c9b7a6;border-radius:8px}input{width:100%}button{background:#382d26;color:#fff}p{overflow-wrap:anywhere}</style>
<h1>儲值測試連線自檢</h1><p>只用獨立 Firebase 測試帳號。本站只驗證登入及讀取自己的角色，不會寫入儲值或更改餘額。</p>
<form id="login"><label>測試電郵<input id="email" type="email" autocomplete="username" required></label><label>測試密碼<input id="password" type="password" autocomplete="current-password" required></label><button id="go">登入並檢查</button></form><p id="result" aria-live="polite"></p>
<script src="/wallet-test-config.js"></script>
<script type="module">
import {initializeApp} from 'https://www.gstatic.com/firebasejs/12.4.0/firebase-app.js';
import {getAuth,inMemoryPersistence,setPersistence,signInWithEmailAndPassword,signOut} from 'https://www.gstatic.com/firebasejs/12.4.0/firebase-auth.js';
const $=s=>document.getElementById(s),cfg=window.XIANG_WALLET_TEST_CONFIG;
if(cfg?.projectId!=='xiang-beauty-wallet-test'){ $('go').disabled=true;$('result').textContent='測試專案設定不符';throw Error('Test project only'); }
const auth=getAuth(initializeApp(cfg,'wallet-preview-connectivity-only'));
await setPersistence(auth,inMemoryPersistence);
$('login').onsubmit=async e=>{
 e.preventDefault();$('go').disabled=true;$('result').textContent='正在檢查…';
 try{
  const c=await signInWithEmailAndPassword(auth,$('email').value.trim(),$('password').value);
  const response=await fetch(location.pathname,{method:'POST',cache:'no-store',headers:{Authorization:'Bearer '+await c.user.getIdToken()}});
  const result=await response.json();if(!response.ok)throw Error(result.error);
  $('result').textContent='測試 Firebase 已連線；'+(result.role==='staff'?'員工角色已驗證。':result.role==='owner'?'店主角色已驗證。':'此帳號未開通測試角色。')+'此頁不執行交易。';
 }catch(e){$('result').textContent=e.message?.startsWith('Firebase:')?'測試帳號登入未完成':e.message||'檢查未完成'}
 finally{$('password').value='';await signOut(auth).catch(()=>{});$('go').disabled=false}
};
</script>`;
const deny=(res,status,error)=>res.status(status).json({error});
const hDigest=/^[\w-]+\.[\w-]+\.[\w-]+$/;
export function checkHandler(env=process.env,request=fetch){
 return async(req,res)=>{
  res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Robots-Tag','noindex');res.setHeader('X-Content-Type-Options','nosniff');
  if(env.VERCEL_ENV!=='preview'||env.VERCEL_GIT_COMMIT_REF!==branch)return deny(res,404,'此檢查只提供獨立測試分支');
  if(req.method==='GET'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.status(200).send(html);}
  if(req.method!=='POST')return deny(res,405,'不支援此方法');
  const token=req.headers.authorization?.match(/^Bearer ([\w.-]{10,8192})$/)?.[1];
  if(!token||!hDigest.test(token))return deny(res,401,'請先登入測試帳號');
  let claims;try{claims=JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString('utf8'))}catch{return deny(res,401,'登入資訊無效')}
  if(claims.aud!==project||claims.iss!=='https://securetoken.google.com/'+project||!claims.exp||claims.exp<=Math.floor(Date.now()/1000)||!/^[\w-]{1,128}$/.test(claims.sub??''))return deny(res,401,'此帳號不屬於獨立測試專案');
  try{
   const check=await request('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key='+webKey,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken:token}),signal:AbortSignal.timeout(9000)});
   if(check.status>=500)return deny(res,503,'Firebase 測試登入暫時無法驗證');
   const identity=check.ok?(await check.json()).users?.[0]:null;
   if(!identity||identity.localId!==claims.sub||identity.disabled===true)return deny(res,401,'測試登入已失效或帳號停用');
   // This authorized GET can read only the signed-in account's own test role; no admin key and no wallet write.
   const staff=await request('https://firestore.googleapis.com/v1/projects/'+project+'/databases/(default)/documents/staff/'+encodeURIComponent(identity.localId),{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(9000)});
   if(staff.status===404)return res.status(200).json({connected:true,role:null,mode:'read-only'});
   if(staff.status===403)return deny(res,403,'登入已驗證，但測試規則未開放讀取此帳號的角色');
   if(!staff.ok)return deny(res,503,'測試角色暫時無法讀取');
   const f=(await staff.json()).fields,role=f?.role?.stringValue;
   return res.status(200).json({connected:true,role:f?.active?.booleanValue===true&&['owner','staff'].includes(role)?role:null,mode:'read-only'});
  }catch{return deny(res,503,'測試 Firebase 連線未完成')}
 };
}
export default checkHandler();
