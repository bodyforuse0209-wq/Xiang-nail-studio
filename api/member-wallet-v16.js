import {createHash} from 'node:crypto';

export const LIMIT=10000000;
const METHODS=new Set(['現金','轉帳','信用卡','LINE Pay','其他']);
const OPS=new Set(['topup','debit','refund','adjust']);
const SAFE_ID=/^[A-Za-z0-9_-]{1,128}$/;
const REF=/^[A-Za-z0-9:_-]{8,96}$/;
const hash=x=>createHash('sha256').update(x).digest('hex');
export class WalletError extends Error {
  constructor(status,message){super(message);this.status=status;}
}
const stop=(s,m)=>{throw new WalletError(s,m);};
const assertId=(x,label,re=SAFE_ID)=>{if(typeof x!=='string'||!re.test(x))stop(422,label+'格式無效');return x;};
const integer=(x,min=1)=>{if(!Number.isSafeInteger(x)||x<min||x>LIMIT)stop(422,'請填有效的整數金額');return x;};
function walletOf(doc){
  if(!doc.exists)return {principal:0,bonus:0,version:0};
  const w=doc.data(), principal=w.principalBalance, bonus=w.bonusBalance, version=w.version??0;
  if(![principal,bonus,version].every(v=>Number.isSafeInteger(v)&&v>=0)||principal+bonus>LIMIT||version>=Number.MAX_SAFE_INTEGER)
    stop(409,'既有錢包資料須先核對，未變更餘額');
  return {principal,bonus,version};
}
function clean(data){
  if(!data||typeof data!=='object'||Array.isArray(data)||!OPS.has(data.kind))stop(422,'交易方式無效');
  const x={kind:data.kind,ref:assertId(data.ref,'交易編號',REF),customerId:assertId(data.customerId,'會員編號'),amount:0,bonus:0,used:0,method:'',target:null,orderRef:null,note:''};
  if(data.note!=null){
    if(typeof data.note!=='string'||data.note.trim().length>120)stop(422,'備註最多 120 字');
    x.note=data.note.trim();
  }
  if(x.kind==='refund'){
    x.target=assertId(data.target,'原交易編號',REF);
    if(!x.note)stop(422,'請填退款原因');
  }else{
    x.amount=integer(data.amount);
    if(x.kind==='topup')x.bonus=integer(data.bonus??0,0);
    if(x.kind==='debit'){
      x.orderRef=assertId(typeof data.orderRef==='string'?data.orderRef.trim().toUpperCase():null,'結帳單號',REF);
      x.used=integer(data.used,1);
      if(x.used>x.amount)stop(422,'儲值抵扣不能超過消費總額');
    }
    if(x.kind==='topup'||(x.kind==='debit'&&x.used<x.amount)){
      if(!METHODS.has(data.method))stop(422,'請選收款方式');
      x.method=data.method;
    }
    if(x.kind==='adjust'){
      if(!x.note||!['plus','minus'].includes(data.direction))stop(422,'請確認調整方向及原因');
      if(data.direction==='minus')x.amount=-x.amount;
    }
  }
  return x;
}
function roleOf(snapshot,uid,ownerUid){
  const data=snapshot.exists&&snapshot.data();
  if(!data||data.active!==true)stop(403,'員工帳號未獲授權或已停用');
  if(data.role==='owner'&&uid===ownerUid)return 'owner';
  if(data.role==='staff')return 'staff';
  stop(403,'此帳號沒有儲值權限');
}
function requireCustomer(snapshot){if(!snapshot.exists||snapshot.data().archived===true)stop(404,'會員不存在或已封存');}
function entry(w,x,original){
  let dp=0, db=0, external=0, sale=0, method=x.method;
  switch(x.kind){
    case 'topup':dp=x.amount;db=x.bonus;external=x.amount;break;
    case 'debit':
      db=-Math.min(w.bonus,x.used);dp=-(x.used+db);external=x.amount-x.used;sale=x.amount;break;
    case 'refund':
      if(!original||original.kind!=='debit'||original.customerId!==x.customerId)stop(404,'找不到這位會員的原扣抵交易');
      if(![original.dp,original.db,original.external,original.sale].every(Number.isSafeInteger)||
         original.dp>0||original.db>0||original.external<0||original.sale<1||original.sale>LIMIT||
         original.external-original.dp-original.db!==original.sale)stop(409,'原交易金額不一致，請人工核對');
      dp=-original.dp;db=-original.db;external=-original.external;sale=-original.sale;method=original.method;
      break;
    case 'adjust':dp=x.amount;break;
  }
  const p=w.principal+dp,b=w.bonus+db;
  if(![p,b].every(v=>Number.isSafeInteger(v)&&v>=0)||p+b>LIMIT)stop(409,'餘額不足，或交易後超過上限');
  return {dp,db,external,sale,method,p,b,beforeP:w.principal,beforeB:w.bonus};
}
const sanitized=row=>{
  const {fingerprint,...result}=row;
  return {...result,createdAt:result.createdAt?.toDate?.().toISOString() ?? (result.createdAt instanceof Date?result.createdAt.toISOString():null)};
};
export function createWallet({db,ownerUid,serverTimestamp}){
  const getRefs=(uid,id)=>{
    const wallet=db.collection('wallets').doc(id);
    return {person:db.collection('staff').doc(uid), customer:db.collection('customers').doc(id), wallet, receipts:wallet.collection('v16Receipts')};
  };
  return {
    async read(uid,id){
      assertId(uid,'員工編號');assertId(id,'會員編號');
      const refs=getRefs(uid,id);
      return db.runTransaction(async tx=>{
        const [s,c,w]=await tx.getAll(refs.person,refs.customer,refs.wallet);
        const role=roleOf(s,uid,ownerUid);requireCustomer(c);
        const balance=walletOf(w);
        const history=role==='owner'?(await tx.get(refs.receipts.orderBy('createdAt','desc').limit(60))).docs.map(x=>sanitized(x.data())):[];
        return {role,customer:{id,name:String(c.data().name||'會員').slice(0,100)},balance,history};
      },{readOnly:true});
    },
    async mutate(uid,data){
      assertId(uid,'員工編號');
      const x=clean(data), refs=getRefs(uid,x.customerId);
      const receipt=refs.receipts.doc(hash(x.ref));
      const requestClaim=db.collection('walletV16RequestClaims').doc(hash(x.ref));
      const claim=x.kind==='debit'?db.collection('walletV16OrderClaims').doc(hash(x.orderRef)):
           x.kind==='refund'?refs.wallet.collection('v16RefundClaims').doc(hash(x.target)):null;
      const originalRef=x.kind==='refund'?refs.receipts.doc(hash(x.target)):null;
      const fingerprint=hash(JSON.stringify(x));
      return db.runTransaction(async tx=>{
        const snapshots=await tx.getAll(refs.person,refs.customer,refs.wallet,receipt,requestClaim,...(claim?[claim]:[]),...(originalRef?[originalRef]:[]));
        const [s,c,w,t,previousRequest,claimed,original]=snapshots;
        const role=roleOf(s,uid,ownerUid);requireCustomer(c);
        if((x.kind==='refund'||x.kind==='adjust')&&role!=='owner')stop(403,'退款與調整餘額僅限店主');
        if(previousRequest.exists){
          const request=previousRequest.data();
          if(request.customerId!==x.customerId||request.operatorUid!==uid||request.fingerprint!==fingerprint)
            stop(409,'交易編號已用於另一筆操作');
          if(!t.exists)stop(409,'交易記錄須先核對');
        }
        if(t.exists){
          const prior=t.data();
          if(prior.fingerprint!==fingerprint||prior.operatorUid!==uid)stop(409,'交易編號已用於另一筆操作');
          return {duplicate:true,transaction:sanitized(prior)};
        }
        if(claimed?.exists)stop(409,x.kind==='refund'?'原交易已退款':'這個結帳單號已扣抵');
        const base=walletOf(w), computed=entry(base,x,original?.exists?original.data():null);
        const ts=serverTimestamp();
        const row={ref:x.ref,customerId:x.customerId,kind:x.kind,orderRef:x.orderRef,originalRef:x.target,
           operatorUid:uid,operatorRole:role,fingerprint,note:x.note,createdAt:ts,...computed};
        tx.create(receipt,row);
        tx.create(requestClaim,{customerId:x.customerId,operatorUid:uid,fingerprint,createdAt:ts});
        if(claim)tx.create(claim,{customerId:x.customerId,ref:x.ref,operatorUid:uid,createdAt:ts});
        tx.set(refs.wallet,{principalBalance:computed.p,bonusBalance:computed.b,version:base.version+1,
            lastTransactionId:x.ref,updatedAt:ts,updatedBy:uid},{merge:true});
        return {duplicate:false,transaction:sanitized({...row,createdAt:null})};
      });
    }
  };
}


export const walletHandler=services=>async (req,res)=>{
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Robots-Tag','noindex');
  try{
    if(!['GET','POST'].includes(req.method)){res.setHeader('Allow','GET, POST');throw new WalletError(405,'不支援此操作');}
    const match=typeof req.headers.authorization==='string'&&req.headers.authorization.match(/^Bearer ([A-Za-z0-9._-]{1,8192})$/);
    if(!match)throw new WalletError(401,'請先登入授權帳號');
    const {auth,wallet}=services();
    let identity;
    try{identity=await auth.verifyIdToken(match[1],true)}catch{throw new WalletError(401,'登入已失效或帳號未獲授權');}
    if(req.method==='POST'){
      if(req.headers['content-type']?.split(';')[0]!=='application/json')throw new WalletError(415,'交易格式無效');
      let data=req.body;
      try{if(typeof data==='string')data=JSON.parse(data);if(!data||Buffer.byteLength(JSON.stringify(data))>4096)throw Error('invalid');}
      catch{throw new WalletError(422,'交易內容無效或太長');}
      return res.status(200).json(await wallet.mutate(identity.uid,data));
    }
    return res.status(200).json(await wallet.read(identity.uid,req.query.customerId));
  }catch(err){
    if(err instanceof WalletError)return res.status(err.status).json({error:err.message});
    return res.status(503).json({error:'無法確認帳務結果，請保留原交易編號後再查詢'});
  }
};

import {initializeApp,getApp} from 'firebase-admin/app';
import {getAuth} from 'firebase-admin/auth';
import {Firestore,FieldValue} from '@google-cloud/firestore';
import {GoogleAuth,IdentityPoolClient} from 'google-auth-library';
import {getVercelOidcToken} from '@vercel/oidc';

const PROJECT='xiang-beauty-wallet-test';
const PROJECT_NUMBER='846049936663';
const BRANCH='wallet-v16-staff-preview';
const POOL='xiang-wallet-preview';
const PROVIDER='vercel-preview';
const SA='xiang-wallet-preview@xiang-beauty-wallet-test.iam.gserviceaccount.com';
const SCOPE='https://www.googleapis.com/auth/cloud-platform';

export function assertKeylessPreview(e){
  if(e.VERCEL_ENV!=='preview'||e.VERCEL_GIT_COMMIT_REF!==BRANCH||
     e.XIANG_WALLET_MODE!=='keyless-test'||e.XIANG_WALLET_ENABLED!=='1'||
     e.XIANG_WALLET_PROJECT!==PROJECT||
     !/^[A-Za-z0-9_-]{12,128}$/.test(e.XIANG_WALLET_OWNER_UID??'')||
     e.FIRESTORE_EMULATOR_HOST||e.FIREBASE_AUTH_EMULATOR_HOST||
     !String(e.XIANG_WALLET_TEST_MEMBER_IDS??'').split(',').every(x=>/^wallet-qa-[A-Za-z0-9_-]{1,64}$/.test(x)))
    throw new WalletError(503,'獨立測試帳本尚未啟用');
}

export function makeKeylessPreview(options={}){
  const {env=process.env, tokenSupplier=getVercelOidcToken} = options;
  let current;
  return ()=>{
    assertKeylessPreview(env);
    if(current)return current;
    const external=new IdentityPoolClient({
      audience:'//iam.googleapis.com/projects/'+PROJECT_NUMBER+'/locations/global/workloadIdentityPools/'+POOL+'/providers/'+PROVIDER,
      subject_token_type:'urn:ietf:params:oauth:token-type:jwt',
      token_url:'https://sts.googleapis.com/v1/token',
      service_account_impersonation_url:'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/'+SA+':generateAccessToken',
      scopes:[SCOPE],
      subject_token_supplier:{getSubjectToken:async()=>{
        const token=await tokenSupplier();
        if(typeof token!=='string'||!token)throw Error('No Vercel runtime identity');
        return token;
      }}
    });
    external.scopes=[SCOPE];
    const auth=new GoogleAuth({projectId:PROJECT,authClient:external,scopes:[SCOPE]});
    const db=new Firestore({projectId:PROJECT,auth,preferRest:true});
    const credential={async getAccessToken(){
      const {token}=await external.getAccessToken();
      if(!token)throw Error('No scoped Google access token');
      const expires=Number(external.credentials.expiry_date)||0;
      const ttl=Math.max(1,Math.floor((expires-Date.now())/1000));
      return {access_token:token,expires_in:ttl};
    }};
    let app;try{app=getApp('xiang-wallet-keyless-test')}catch{
      app=initializeApp({projectId:PROJECT,credential},'xiang-wallet-keyless-test');
    }
    const baseWallet=createWallet({
      db, ownerUid:env.XIANG_WALLET_OWNER_UID, serverTimestamp:()=>FieldValue.serverTimestamp()
    });
    const allow=new Set(env.XIANG_WALLET_TEST_MEMBER_IDS.split(','));
    const requireFixture=id=>{if(!allow.has(id))throw new WalletError(403,'預覽只允許已指定的假會員');};
    current={auth:getAuth(app),wallet:{
      read(uid,id){requireFixture(id);return baseWallet.read(uid,id);},
      mutate(uid,data){requireFixture(data?.customerId);return baseWallet.mutate(uid,data);}
    }};
    return current;
  };
}

export default walletHandler(makeKeylessPreview());
