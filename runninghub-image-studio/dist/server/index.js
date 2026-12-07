const ROOT='https://www.runninghub.ai';
const ID='2126972675172528130';
const MAX_FILE=5*1024*1024, MAX_TOTAL=12*1024*1024;
const MAX_JSON=Math.ceil(MAX_TOTAL*4/3)+128*1024;
const defaultResolutions=['1K','1.5K','2K'];
const ratios=['自动','1:1','3:4','4:3','9:16','16:9','2:3','3:2'];
const basic={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'};
const statusSet=['QUEUED','RUNNING','SUCCESS','FAILED','CANCELLED'];
class Fault extends Error{constructor(status,message){super(message);this.status=status}}
const json=(x,status=200)=>Response.json(x,{status,headers:basic});
const types={STRING:'text',TEXT:'text',TEXTAREA:'text',IMAGE:'image',LIST:'choice',SELECT:'choice',INT:'number',FLOAT:'number',NUMBER:'number',BOOLEAN:'bool',BOOL:'bool',SWITCH:'bool',CHECKBOX:'bool'};
const short=(x,n=100)=>String(x??'').slice(0,n);
function options(item){
 let v=item.fieldData??item.options??item.fieldOptions??[];
 if(typeof v==='string'){try{v=JSON.parse(v)}catch{v=v.split(',')}}
 if(!Array.isArray(v))v=v?.options??v?.values??[];
 if(!Array.isArray(v))return [];
 return v.map(e=>typeof e==='object'&&e!==null?(e.value??e.index??e.label??''):e).filter(e=>['number','string','boolean'].includes(typeof e)&&String(e).trim()!=='').slice(0,40);
}
async function upstream(rh,path,o){
 const stage=path.startsWith('/api/webapp/')?'schema':path.includes('/upload/')?'upload':path.includes('/query')?'query':'submit';
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),25000);
 try{
  let res;
  try{res=await rh(ROOT+path,{...o,redirect:'manual',signal:controller.signal})}
  catch(e){
   // Log only the stage and error class. Never log fetch URLs, headers, or bodies.
   const kind=controller.signal.aborted?'TIMEOUT':e instanceof TypeError?'NETWORK':'REQUEST';
   console.warn('runninghub',stage,kind);
   const message=kind==='TIMEOUT'?'RunningHub 响应超时。':'站点未能连接 RunningHub。';
   const suffix=stage==='submit'?'请先到 RunningHub 核对是否已提交，再重试。':'请稍后重试。';
   throw new Fault(502,message+suffix+'（RH-'+kind+'）');
  }
  if(res.status>=300&&res.status<400)throw new Fault(502,'RunningHub 接口返回了跳转（HTTP '+res.status+'），未转发密钥。');
  if([401,403].includes(res.status))throw new Fault(401,'RunningHub 拒绝了请求。请检查 API Key 和应用权限（HTTP '+res.status+'）。');
  if(res.status===429)throw new Fault(503,'RunningHub 请求过于频繁，请稍后再查。');
  if(!res.ok)throw new Fault(502,'RunningHub 请求失败（HTTP '+res.status+'）。');
  try{
   const body=await res.text();
   // Preserve unsafe 19-digit identifiers in both parent/child task lists.
   return JSON.parse(body.replace(/"(taskId|parentTaskId)"\s*:\s*(\d{8,30})(?=\s*[,}\]])/g,'"$1":"$2"'));
  }catch{throw new Fault(502,'RunningHub 没有返回可读的 API 响应（RH-JSON）。')}
 }finally{clearTimeout(timer)}
}
function post(rh,key,path,body){
 const form=body instanceof FormData;
 return upstream(rh,path,{method:'POST',headers:form?{Authorization:'Bearer '+key}:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:form?body:JSON.stringify(body)});
}
async function getSchema(rh,key,env){
 let list;
 if(env.RUNNINGHUB_NODE_SCHEMA){
  try{const raw=JSON.parse(env.RUNNINGHUB_NODE_SCHEMA);list=raw?.nodeInfoList??raw}catch{throw new Fault(503,'备用节点配置不是有效的 JSON。')}
 }else{
  const path='/api/webapp/apiCallDemo?'+new URLSearchParams({apiKey:key,webappId:ID});
  const raw=await upstream(rh,path,{method:'GET',headers:{Authorization:'Bearer '+key,Accept:'application/json'}});
  const code=raw?.code;
  if(String(code)==='332'||raw?.msg==='USER_DOES_NOT_EXIST')throw new Fault(401,'RunningHub 未识别这个 API Key（332）。请在 runninghub.ai 控制台核对。');
  if(code!==undefined&&String(code)!=='0'){
   const n=/^\d{1,6}$/.test(String(code))?'（代码 '+code+'）':'';
   throw new Fault(502,'RunningHub 未返回应用参数'+n+'。请检查密钥权限和应用是否可用。');
  }
  list=raw?.data?.nodeInfoList??raw?.nodeInfoList;
 }
 if(!Array.isArray(list))throw new Fault(502,'无法读取应用参数，请检查密钥和应用调用权限。');
 const unique=new Set();
 let imageCount=0;
 const fields=list.slice(0,36).flatMap(n=>{
  if(!n||typeof n!=='object')return [];
  const nodeId=short(n.nodeId,32), fieldName=short(n.fieldName,96), raw=short(n.fieldType,40).toUpperCase(); let kind=types[raw];
  if(!kind||!/^\d+$/.test(nodeId)||! /^[\w.\- ]{1,96}$/.test(fieldName))return [];
  const id=nodeId+':'+fieldName;
  if(unique.has(id))return [];unique.add(id);
  if(kind==='image'&&++imageCount>6)return [];
  const label=short(n.description||n.fieldName,85);
  const defValue=kind==='image'?'':short(n.fieldValue,3000);
  const resPattern=/(?:resolution|分辨率|清晰度|画质)/i;
  const names=fieldName+' '+label+' '+short(n.descriptionEn,85);
  const isManual=kind!=='image'&&/(?:填写|填入|手填|手动|自定义|输入)\s*(?:的)?(?:分辨率|尺寸)|manual[ _-]*(?:resolution|size)|(?:custom|enter|input)[ _-]*(?:resolution|size)|(?:resolution|size)[ _-]*(?:custom|manual|input)/i.test(names);
  const isZip=kind!=='image'&&/(?:^|[^a-z])zip(?:$|[^a-z])|直出\s*zip|zip(?:输出|压缩|打包)|(?:压缩|打包)\s*zip|zipoutput|outputzip|savezip|enablezip|直出压缩包|打包输出/i.test(names);
  const resRole=!isManual&&!isZip&&(kind==='text'||kind==='choice')&&(resPattern.test(names)||/^(?:quality|size)$/i.test(fieldName)&&/^(?:1|1\.5|2)k$/i.test(defValue));
  let choices=kind==='choice'?options(n):[];
  if(resRole){kind='choice';if(!choices.length)choices=defValue.endsWith('k')?defaultResolutions.map(x=>x.toLowerCase()):defaultResolutions}
  if(kind==='choice'&&!choices.length&&!isZip&&!isManual)return [];
  return [{id,nodeId,fieldName,kind,label,choices,defValue,role:isZip?'zip':isManual?'manualResolution':resRole?'resolution':null,optional:n.required===false||/可选|optional/i.test(label)}]
 });
 const texts=fields.filter(f=>f.kind==='text'&&!['zip','manualResolution'].includes(f.role));
 const prompt=texts.find(f=>/prompt|提示词|提示語/.test((f.fieldName+' '+f.label).toLowerCase())&&!/negative|反向|负面/i.test(f.label+' '+f.fieldName))??texts[0];
 if(!prompt||!fields.some(f=>f.kind==='image'))throw new Fault(502,'接口未返回可用的提示词和参考图节点，已停用提交，避免用默认参数扣费。');
 return {fields,promptId:prompt.id};
}
const enc=new TextEncoder();
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');
const unhex=s=>Uint8Array.from(s.match(/../g)||[],x=>parseInt(x,16));
async function hkey(key){return crypto.subtle.importKey('raw',enc.encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign','verify'])}
async function sign(key,user,id){return id+'.'+hex(await crypto.subtle.sign('HMAC',await hkey(key),enc.encode(user+'|'+id)))}
async function unsign(key,user,ref){
 const m=/^(\d{8,30})\.([a-f\d]{64})$/.exec(ref??'');
 if(!m||!await crypto.subtle.verify('HMAC',await hkey(key),unhex(m[2]),enc.encode(user+'|'+m[1])))throw new Fault(400,'无效的任务编号。');
 return m[1];
}
const imageFormatError='参考图格式不支持，请选 JPG、PNG 或 WebP。';
function sniffImage(b){
 const is=(offset,values)=>values.every((x,i)=>b[offset+i]===x);
 if(is(0,[255,216,255]))return 'image/jpeg';
 if(is(0,[137,80,78,71,13,10,26,10]))return 'image/png';
 if(is(0,[82,73,70,70])&&is(8,[87,69,66,80]))return 'image/webp';
 return '';
}
function likeBlob(f){return f&&typeof f==='object'&&typeof f.slice==='function'&&typeof f.size==='number';}
async function checkedImage(f){
 if(f===null||f===''||(likeBlob(f)&&f.size===0))return null;
 if(f&&typeof f==='object'&&typeof f.base64==='string'){
  const base=f.base64;
  if(base.length>Math.ceil(MAX_FILE/3)*4)throw new Fault(413,'参考图每张不能超过 5 MB。');
  let bytes;
  try{const decoded=atob(base);if(!decoded)return null;bytes=new Uint8Array(decoded.length);for(let i=0;i<decoded.length;i++)bytes[i]=decoded.charCodeAt(i)}
  catch{throw new Fault(400,'参考图读取失败，请重新选择此图片。')}
  if(bytes.byteLength>MAX_FILE)throw new Fault(413,'参考图每张不能超过 5 MB。');
  const type=sniffImage(bytes);if(!type)throw new Fault(400,imageFormatError);
  return new Blob([bytes],{type});
 }
 if(!likeBlob(f))throw new Fault(400,'浏览器提交的图片无法读取，请刷新新版页面后重试。');
 if(f.size>MAX_FILE)throw new Fault(413,'参考图每张不能超过 5 MB。');
 const type=sniffImage(new Uint8Array(await f.slice(0,12).arrayBuffer()));
 if(!type)throw new Fault(400,imageFormatError);
 return f.type===type?f:f.slice(0,f.size,type);
}
async function readJSON(req){
 const reader=req.body?.getReader();if(!reader)throw new Fault(400,'没有收到表单。');
 const decoder=new TextDecoder();let count=0,body='';
 try{
  while(true){const {done,value}=await reader.read();if(done)break;count+=value.byteLength;
   if(count>MAX_JSON){reader.cancel().catch(()=>{});throw new Fault(413,'参考图合计不能超过 12 MB。')}
   body+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(body+decoder.decode());
 }catch(e){if(e instanceof Fault)throw e;throw new Fault(400,'无法读取表单，请重新选择图片。')}
 finally{reader.releaseLock()}
}
const record=v=>v&&typeof v==='object'&&!Array.isArray(v);
async function parseForm(req){
 const mime=req.headers.get('Content-Type')??'';
 const isJSON=/^application\/json\b/i.test(mime);
 const cap=isJSON?MAX_JSON:MAX_TOTAL+64000;
 if(Number(req.headers.get('content-length'))>cap)throw new Fault(413,'参考图合计不能超过 12 MB。');
 if(isJSON){
  const parsed=await readJSON(req);
  if(!record(parsed?.fields)||!record(parsed?.images))throw new Fault(400,'表单内容无效。');
  const fields=Object.entries(parsed.fields), images=Object.entries(parsed.images);
  if(fields.some(([,v])=>typeof v!=='string')||images.some(([,v])=>!record(v)||typeof v.base64!=='string'))throw new Fault(400,'表单内容无效。');
  return [...fields,...images];
 }
 if(!/^multipart\/form-data\b/i.test(mime))throw new Fault(400,'请用表单上传图片。');
 try{return [...(await req.formData()).entries()]}catch{throw new Fault(400,'无法读取上传内容，请刷新页面后重试。')}
}
const hiddenField=f=>['zip','manualResolution'].includes(f.role);
const validId=x=>typeof x==='string'&&/^\d{8,30}$/.test(x);
function zipOff(f){
 const falseValue=f.choices.find(v=>/^(?:false|0|off|disabled?|no|否|关|关闭|禁用|不打包|不压缩)$/i.test(String(v).trim()));
 if(falseValue!==undefined)return String(falseValue);
 const imageValue=f.choices.find(v=>/^(?:image|png|jpg|webp|图片|原图|不使用zip)$/i.test(String(v).trim()));
 if(imageValue!==undefined)return String(imageValue);
 if(f.kind==='bool')return 'false';
 const known={true:'false',false:'false',on:'off',off:'off',enable:'disable',disable:'disable',enabled:'disabled',disabled:'disabled','1':'0','0':'0','是':'否','否':'否','开':'关','关':'关','开启':'关闭','关闭':'关闭'};
 if(!f.choices.length&&Object.hasOwn(known,f.defValue.toLowerCase()))return known[f.defValue.toLowerCase()];
 return undefined;
}
function results(raw){
 const status=short(raw?.status,20).toUpperCase();
 if(!statusSet.includes(status))throw new Fault(502,'RunningHub 未返回有效任务状态，请到官方控制台确认。');
 const images=(Array.isArray(raw.results)?raw.results:[]).flatMap(x=>{
  const url=x?.url,ext=short(x?.outputType,30).toLowerCase();
  if(typeof url!=='string'||url.length>8192||!/^https:\/\//i.test(url))return [];
  try{
   const u=new URL(url);
   if(u.username||u.password||/zip/.test(ext)||/\.zip$/i.test(u.pathname))return [];
   if(!/^(?:image\/)?(?:png|jpe?g|webp|gif|avif)$/i.test(ext)&&!/\.(png|jpe?g|webp|gif|avif)$/i.test(u.pathname))return [];
   return [url];
  }catch{return []}
 }).slice(0,12);
 const code=short(raw.errorCode,40);
 const safeCode=/^[\w.-]+$/.test(code)?code:'';
 return {status,images,...(status==='FAILED'?{error:safeCode==='1501'?'RunningHub 未通过内容审核。请使用符合平台规则的素材和描述。':'RunningHub 生成失败'+(safeCode?'（'+safeCode+'）':'')+'，可到官方控制台查看。'}:{})};
}
function descendantIds(raw,root){
 const rows=Array.isArray(raw?.taskUsageList)?raw.taskUsageList.slice(0,100):[];
 const seen=new Set([root]), queue=[root], children=[];
 while(queue.length&&children.length<8){
  const parent=queue.shift();
  for(const row of rows){
   if(children.length>=8)break;
   const id=row?.taskId;
   if(!validId(id)||seen.has(id)||row.parentTaskId!==parent)continue;
   seen.add(id);children.push(id);queue.push(id);
  }
 }
 return children;
}
async function originalResults(rh,key,taskId){
 const read=id=>post(rh,key,'/openapi/v2/query',{taskId:id});
 const primaryRaw=await read(taskId), primary=results(primaryRaw);
 if(primary.status!=='SUCCESS')return primary;
 const children=descendantIds(primaryRaw,taskId);
 const attempts=await Promise.allSettled(children.map(async id=>results(await read(id))));
 const states=attempts.filter(x=>x.status==='fulfilled').map(x=>x.value);
 const childImages=states.flatMap(x=>x.images);
 const images=[...new Set([...childImages,...primary.images])].slice(0,12);
 if(states.some(x=>x.status==='QUEUED'||x.status==='RUNNING'))return {status:'RUNNING',images};
 const failedRead=attempts.find(x=>x.status==='rejected');
 if(!images.length&&failedRead)throw failedRead.reason;
 return {status:'SUCCESS',images,...(!images.length?{notice:'RunningHub 没有返回可打开的原图链接。本站不会下载 ZIP。'}:{})};
}
export async function app(req,env,rh=fetch,assets={}) {
 try {
  const url=new URL(req.url), path=url.pathname;
  if(!path.startsWith('/api/')){
   const mime={'/':'text/html; charset=utf-8','/studio.js':'text/javascript; charset=utf-8','/studio.css':'text/css; charset=utf-8'}[path];
   if(!mime||!['GET','HEAD'].includes(req.method))return new Response('Not found',{status:404,headers:basic});
   return new Response(req.method==='HEAD'?null:(assets[path]??''),{headers:{...basic,'Content-Type':mime,'Content-Security-Policy':"default-src 'self'; img-src 'self' blob: https:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'self'"}});
  }
  if(req.method==='POST'&&req.headers.get('Origin')!==url.origin)return json({error:'仅接受来自本网站的提交。'},403);
  if(req.headers.get('Origin')&&req.headers.get('Origin')!==url.origin)return json({error:'不允许跨站调用。'},403);
  const key=req.headers.get('X-RunningHub-Key')?.trim();
  if(!key||! /^[A-Za-z0-9_-]{16,128}$/.test(key))return json({error:'请在密钥设置里填写有效的 RunningHub API Key。'},401);
  const user='rh-public-byok-v1';
  if(path==='/api/schema'&&req.method==='GET'){const schema=await getSchema(rh,key,env);return json({...schema,fields:schema.fields.filter(f=>!hiddenField(f))});}
  if(path==='/api/result'&&req.method==='GET'){
   const taskId=await unsign(key,user,url.searchParams.get('ref'));
   return json(await originalResults(rh,key,taskId));
  }
  if(path!=='/api/generate'||req.method!=='POST')return json({error:'未找到接口。'},404);
  const entries=await parseForm(req), form=new Map(entries);
  const {fields,promptId}=await getSchema(rh,key,env);
  const supportsResolution=fields.some(f=>f.role==='resolution');
  const supported=new Set(['ratio',...(!supportsResolution?['fallbackResolution']:[]),...fields.map(f=>f.id)]);
  if(entries.length!==form.size||[...form.keys()].some(k=>!supported.has(k)))throw new Fault(400,'表单已更新，请刷新后再提交。');
  const ratio=form.get('ratio')||'自动';
  if(!ratios.includes(ratio))throw new Fault(400,'请选择支持的画面比例。');
  const fallbackRes=form.get('fallbackResolution');
  if(fallbackRes&&!defaultResolutions.includes(fallbackRes))throw new Fault(400,'请选择支持的分辨率。');
  const inputs=[];let total=0,files=0;
  for(const f of fields){
   if(f.role==='manualResolution')continue;
   if(f.role==='zip'){
    const value=zipOff(f);if(value!==undefined)inputs.push({f,value});
    continue;
   }
   let x=form.get(f.id);
   if(f.kind==='image'){
    const img=await checkedImage(x??null);if(!img)continue;
    total+=img.size;if(total>MAX_TOTAL)throw new Fault(413,'参考图合计不能超过 12 MB。');
    files++;inputs.push({f,file:img});continue;
   }
   if(x!==undefined&&typeof x!=='string')throw new Fault(400,'表单内容无效。');
   if(f.id===promptId&&(!x||!String(x).trim()))throw new Fault(400,'请填写提示词。');
   if(x==null||x==='')continue;
   if(f.kind==='choice'&&!f.choices.some(v=>String(v)===x))throw new Fault(400,'请选择应用支持的选项。');
   if(f.kind==='bool'&&!['true','false'].includes(x))throw new Fault(400,'开关值不正确。');
   if(f.kind==='number'&&(!Number.isFinite(Number(x))||x.length>32))throw new Fault(400,'数字输入无效。');
   if(x.length>3000)throw new Fault(400,'单项最多 3,000 字。');
   if(f.id===promptId){
    if(ratio!=='自动')x=x.trim()+'\n输出画面比例：'+ratio+'。';
    if(fallbackRes)x=x.trim()+'\n输出分辨率：'+fallbackRes+'。';
   }
   inputs.push({f,value:x});
  }
  if(!files)throw new Fault(400,'请上传至少一张参考图。');
  if(total>MAX_TOTAL)throw new Fault(413,'参考图合计不能超过 12 MB。');
  const nodeInfoList=[];
  for(const {f,file,value} of inputs){
   let fieldValue=value;
   if(file){
    const d=new FormData();d.append('file',file,'reference.'+({'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[file.type]));
    const out=await post(rh,key,'/openapi/v2/media/upload/binary',d);
    const name=out?.data?.fileName;
    if(out?.code!==0||typeof name!=='string'||!name)throw new Fault(502,'RunningHub 未接收参考图，未提交生图任务。');
    fieldValue=short(name,1024);
   }
   nodeInfoList.push({nodeId:f.nodeId,fieldName:f.fieldName,fieldValue});
  }
  const raw=await post(rh,key,'/openapi/v2/run/ai-app/'+ID,{nodeInfoList,instanceType:'default',usePersonalQueue:false});
  const id=short(raw?.taskId,50);
  if(!/^\d{8,30}$/.test(id))throw new Fault(502,'RunningHub 未返回任务编号。请检查会员权限、积分和官方任务记录。');
  const start=results(raw);
  if(start.status==='SUCCESS'&&(!start.images.length||descendantIds(raw,id).length))start.status='RUNNING';
  return json({...start,token:await sign(key,user,id)});
 }catch(e){return e instanceof Fault?json({error:e.message},e.status):json({error:'站点暂时无法处理请求，请稍后重试。'},500)}
}

const bundled={"/":"<!doctype html>\n<html lang=\"zh-CN\"><head>\n<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<meta name=\"description\" content=\"RunningHub 图生图工作台。\">\n<title>图生图工作台</title><link rel=\"stylesheet\" href=\"/studio.css?v=6\"><script defer src=\"/studio.js?v=6\"></script>\n</head><body>\n<div class=\"shell\">\n<header><div class=\"brand\"><span class=\"logo\" aria-hidden=\"true\">◈</span><span>影像工坊</span></div><button class=\"secondary key-toggle\" type=\"button\" id=\"keyToggle\" aria-expanded=\"false\" aria-controls=\"setup\">密钥设置</button></header>\n<main>\n\n<div class=\"desk\">\n<section class=\"card\" aria-labelledby=\"settings\"><div class=\"cardtop\"><h2 id=\"settings\">生成设置</h2><span id=\"health\" class=\"badge\" role=\"status\">正在检查</span></div>\n<form id=\"setup\" class=\"notice\" hidden>\n<label class=\"field\" for=\"keyInput\">RunningHub API Key<input type=\"password\" id=\"keyInput\" placeholder=\"粘贴 API Key\" autocomplete=\"off\" autocapitalize=\"none\" spellcheck=\"false\" maxlength=\"128\"></label>\n<div class=\"key-actions\"><button class=\"secondary\" type=\"submit\">保存密钥</button><button class=\"secondary\" type=\"button\" id=\"keyClear\" hidden>清除密钥</button><button class=\"secondary\" type=\"button\" id=\"keyRetry\" hidden>重试连接</button></div>\n<p class=\"fine\" id=\"keyHint\">仅保存在此浏览器。调用时由本站转发给 RunningHub。</p>\n</form>\n<form id=\"form\">\n<div id=\"previewform\"><label class=\"field\">提示词<textarea disabled placeholder=\"例：保留产品外观，换成浅灰色影棚背景。\"></textarea></label></div>\n<div id=\"fields\"></div>\n<fieldset class=\"reference\"><legend>参考图</legend><div id=\"referenceGrid\" class=\"reference-grid\"></div></fieldset>\n<div class=\"generation-pair\" id=\"generationPair\"><label class=\"field\" id=\"resolutionSlot\">分辨率<select id=\"resolution\" disabled><option>1K</option><option>1.5K</option><option>2K</option></select></label><label class=\"field\">画面比例<select name=\"ratio\" id=\"ratio\" disabled><option>自动</option><option>1:1</option><option>3:4</option><option>4:3</option><option>9:16</option><option>16:9</option><option>2:3</option><option>3:2</option></select></label></div>\n<div id=\"error\" role=\"alert\" hidden></div>\n<p class=\"fine\">生成由 RunningHub 扣费。</p>\n<button class=\"primary\" type=\"submit\" id=\"run\" disabled>生成图片</button>\n</form></section>\n<section class=\"card result\" aria-labelledby=\"results\"><div class=\"cardtop\"><h2 id=\"results\">结果预览</h2><span id=\"stage\" class=\"badge\" role=\"status\">等待生成</span></div>\n<div id=\"canvas\" class=\"canvas\"><div class=\"empty\"><span aria-hidden=\"true\">▧</span><strong>生成结果将在这里显示</strong><p>生成后请在 24 小时内保存。</p></div></div>\n<button class=\"secondary\" id=\"resume\" type=\"button\" hidden>继续查询</button>\n</section></div></main>\n<footer><a href=\"https://www.runninghub.ai/zh-cn/call-api/api-detail/2126972675172528130?apiType=4\" target=\"_blank\" rel=\"noopener noreferrer\">RunningHub 应用详情</a></footer>\n</div></body></html>\n","/studio.js":"'use strict';\nconst $=id=>document.getElementById(id);\ndocument.querySelector('.intro')?.remove();\nlet schema=null, active=null, timer=null, inFlight=false, busy=false, attempts=0, shown=false, revision=0;\nconst keyName='rh-studio.runninghub-key';\nfunction loadKey(){try{return localStorage.getItem(keyName)||''}catch{return ''}}\nlet key=loadKey();\nconst el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};\nconst standardResolutions=['1K','1.5K','2K'];\nasync function detectImage(file){\n const b=new Uint8Array(await file.slice(0,12).arrayBuffer());\n const is=(off,...bytes)=>bytes.every((v,i)=>b[off+i]===v);\n if(is(0,255,216,255))return 'image/jpeg';\n if(is(0,137,80,78,71,13,10,26,10))return 'image/png';\n if(is(0,82,73,70,70)&&is(8,87,69,66,80))return 'image/webp';\n return '';\n}\nfunction encodeImage(file){\n return new Promise((resolve,reject)=>{\n  const reader=new FileReader();\n  reader.onerror=()=>reject(Error('参考图读取失败，请重新选择。'));\n  reader.onload=()=>{const val=String(reader.result??'');const comma=val.indexOf(',');if(comma<0)reject(Error('无法读取这张图片。'));else resolve(val.slice(comma+1))};\n  reader.readAsDataURL(file);\n });\n}\nfunction configureResolution(spec,enabled){\n let label=$('resolutionSlot');\n if(!label){\n  // Handle a browser that temporarily has a cached older page shell.\n  const ratioLabel=$('ratio').closest('label');\n  const pair=el('div',undefined,'generation-pair');pair.id='generationPair';ratioLabel.before(pair);\n  label=el('label',undefined,'field');label.id='resolutionSlot';pair.append(label,ratioLabel);\n }\n const select=el('select');select.id='resolution';select.name=spec?.id??'fallbackResolution';select.disabled=!enabled;\n const choices=spec?.choices??standardResolutions;\n for(const c of choices){const option=el('option',String(c));option.value=String(c);select.append(option)}\n if(spec&&choices.some(c=>String(c)===spec.defValue))select.value=spec.defValue;\n label.replaceChildren(el('span','分辨率'),select);\n}\n\nfunction error(msg=''){$('error').textContent=msg;$('error').hidden=!msg}\nasync function api(path,opts={}){\n const res=await fetch(path,{...opts,headers:{...opts.headers,'X-RunningHub-Key':key},cache:'no-store'});\n let data;try{data=await res.json()}catch{throw Error('无法读取站点响应，请刷新后再试。')}\n if(!res.ok)throw Error(data.error||'请求失败，请稍后再试。');\n return data;\n}\nfunction renderReferenceSlots(){\n let root=$('referenceGrid');\n if(!root){\n  // A cached previous HTML shell may receive the new script first.\n  $('previewform')?.querySelector('.drop')?.remove();\n  const fieldset=el('fieldset',undefined,'reference');\n  root=el('div',undefined,'reference-grid');root.id='referenceGrid';\n  fieldset.append(el('legend','参考图'),root);$('fields').after(fieldset);\n }\n return Array.from({length:6},(_,i)=>{\n  const number=i+1, id='reference-'+number;\n  const tile=el('div',undefined,'reference-tile');\n  const label=el('label',undefined,'reference-select');label.htmlFor=id;\n  const img=el('img');img.alt='';img.hidden=true;\n  const plus=el('span','+','reference-plus');plus.setAttribute('aria-hidden','true');\n  const caption=el('span','参考图 '+number,'reference-caption');\n  label.append(img,plus,caption);\n  const input=el('input');input.type='file';input.id=id;input.accept='.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp';\n  input.className='reference-input';input.setAttribute('aria-label','上传或替换参考图 '+number);\n  const remove=el('button','×','reference-remove');remove.type='button';remove.hidden=true;remove.setAttribute('aria-label','清空参考图 '+number);\n  let previewURL;\n  const clear=(reset=true)=>{\n   if(previewURL){URL.revokeObjectURL(previewURL);previewURL=null}\n   if(reset)input.value='';\n   img.removeAttribute('src');img.hidden=true;remove.hidden=true;plus.hidden=false;tile.classList.remove('has-image');\n  };\n  input.addEventListener('change',async()=>{\n   const file=input.files[0];clear(false);\n   if(!file)return;\n   if(file.size>5*1024*1024){clear();error('参考图每张不能超过 5 MB。');return}\n   let type;try{type=await detectImage(file)}catch{}\n   if(input.files[0]!==file)return;\n   if(!type){clear();error('参考图格式不支持，请选 JPG、PNG 或 WebP。');return}\n   error();previewURL=URL.createObjectURL(file.type===type?file:file.slice(0,file.size,type));img.src=previewURL;img.hidden=false;plus.hidden=true;remove.hidden=false;tile.classList.add('has-image');\n  });\n  remove.addEventListener('click',()=>{clear();input.focus();error()});\n  tile.append(input,label,remove);root.append(tile);\n  return {input,tile,caption,clear,number};\n });\n}\nconst referenceSlots=renderReferenceSlots();\nfunction bindReferenceSlots(s){\n const images=s.fields.filter(f=>f.kind==='image');\n const unavailable=[];\n for(const slot of referenceSlots){\n  const f=images[slot.number-1];\n  if(!f&&slot.input.files.length){slot.clear();unavailable.push(slot.number)}\n  if(f){slot.input.name=f.id;slot.input.disabled=false;slot.caption.textContent='参考图 '+slot.number;slot.tile.title=f.label}\n  else {slot.input.removeAttribute('name');slot.input.disabled=true;slot.caption.textContent=slot.number+' · 不支持';slot.tile.title='当前应用没有此位置'}\n }\n if(unavailable.length)error('当前应用不支持位置 '+unavailable.join('、')+'，这些格子的图片未提交。');\n}\nfunction setupFields(s){\n const container=$('fields');container.replaceChildren();\n const res=s.fields.find(f=>f.role==='resolution');\n const sorted=s.fields.filter(f=>f.kind!=='image'&&f!==res).sort((a,b)=>Number(b.id===s.promptId)-Number(a.id===s.promptId));\n for(const f of sorted){\n  const main=f.id===s.promptId;\n  const label=el('label',undefined,'field');\n  label.append(el('span',main?'提示词':f.label));\n  let input;\n  if(f.kind==='choice'||f.kind==='bool'){\n   input=el('select');\n   const choices=f.kind==='bool'?[true,false]:f.choices;\n   for(const c of choices){const opt=el('option',f.kind==='bool'?(c?'开启':'关闭'):String(c));opt.value=String(c);input.append(opt);}\n   if(choices.some(c=>String(c)===f.defValue))input.value=f.defValue;\n  }else if(f.kind==='number'){input=el('input');input.type='number';input.step='any';input.value=f.defValue;}\n  else{input=el('textarea');input.maxLength=3000;input.value=main?'':f.defValue;if(main)input.placeholder='例：保留产品外观，换成浅灰色影棚背景。';}\n  if(main)input.required=true;label.append(input);\n  input.name=f.id;container.append(label);\n }\n bindReferenceSlots(s);configureResolution(res,true);\n $('previewform').hidden=true;$('ratio').disabled=false;\n}\nfunction lock(v){busy=v;$('run').disabled=v||!schema;$('run').textContent=v?'正在处理…':'生成图片'}\nfunction render(d){\n const states={RUNNING:'生成中',QUEUED:'排队中',SUCCESS:'生成完成',FAILED:'生成失败',CANCELLED:'已取消'};\n $('stage').textContent=states[d.status]??'等待查询';\n if(d.status==='FAILED')error(d.error??'生成失败，请在 RunningHub 查看。');\n const result=$('canvas');\n if(d.images?.length){\n  const gallery=el('div',undefined,'gallery');\n  d.images.forEach((url,i)=>{\n   const fig=el('figure');const img=el('img');img.src=url;img.alt='原图 '+(i+1);img.referrerPolicy='no-referrer';\n   const a=el('a','打开原图');a.href=url;a.target='_blank';a.rel='noopener noreferrer';\n   fig.append(img,a);gallery.append(fig);\n  });result.replaceChildren(gallery);result.classList.add('filled');shown=true;\n }else{\n  const box=el('div',undefined,'empty');\n  box.append(el('span','▧'),el('strong',states[d.status]??'任务已提交'),el('p',d.status==='SUCCESS'?(d.notice||'RunningHub 没有返回可预览的原图。'):d.status==='QUEUED'||d.status==='RUNNING'?'此页面会自动查询结果。':'可回到生成设置再试一次。'));\n  result.replaceChildren(box);result.classList.remove('filled');shown=false;\n }\n}\nconst terminal=s=>['SUCCESS','FAILED','CANCELLED'].includes(s);\nfunction save(v){try{v?sessionStorage.setItem('rh-active',v):sessionStorage.removeItem('rh-active')}catch{}}\nfunction read(){try{return sessionStorage.getItem('rh-active')}catch{return null}}\nfunction finish(){active=null;save(null);lock(false);$('resume').hidden=true;}\nasync function poll(){\n if(!active||inFlight)return;\n inFlight=true;const stamp=revision;\n try{\n  const d=await api('/api/result?ref='+encodeURIComponent(active));if(stamp!==revision)return;render(d);\n  if(terminal(d.status)){finish();return;}\n  if(++attempts>=48){$('resume').hidden=false;$('stage').textContent='查询已暂停';return;}\n  timer=setTimeout(poll,5500);\n }catch(e){if(stamp!==revision)return;error(e.message);$('resume').hidden=false;$('stage').textContent='查询已暂停';}\n finally{inFlight=false}\n}\n$('resume').addEventListener('click',()=>{clearTimeout(timer);error();attempts=0;$('resume').hidden=true;poll()});\n$('form').addEventListener('submit',async ev=>{\n ev.preventDefault();if(!schema||busy)return;error();\n const fields=Object.fromEntries([...new FormData(ev.currentTarget)].filter(([,v])=>typeof v==='string'));\n const files=referenceSlots.map(({input})=>[input.name,input.files[0]]).filter(([name,f])=>name&&f&&f.size>0);\n if(!files.length){error('请至少选择一张参考图。');return}\n if(files.some(([,f])=>f.size>5*1024*1024)){error('参考图每张不能超过 5 MB。');return}\n if(files.reduce((n,[,f])=>n+f.size,0)>12*1024*1024){error('参考图合计不能超过 12 MB。');return}\n lock(true);const stamp=revision;$('stage').textContent='上传并提交';\n try{\n  const images={};\n  for(const [id,file] of files){\n   if(!await detectImage(file))throw Error('参考图格式不支持，请选 JPG、PNG 或 WebP。');\n   images[id]={base64:await encodeImage(file)};\n  }\n  if(stamp!==revision)return;\n  const body=JSON.stringify({fields,images});\n  const d=await api('/api/generate',{method:'POST',headers:{'Content-Type':'application/json'},body});if(stamp!==revision)return;render(d);\n  if(terminal(d.status)){finish();return}\n  active=d.token;save(active);attempts=0;timer=setTimeout(poll,4500);\n }catch(e){if(stamp!==revision)return;error(e.message);$('stage').textContent=shown?'保留上次结果':'未能确认提交';lock(false)}\n});\nfunction panel(open){\n $('setup').hidden=!open;$('keyToggle').setAttribute('aria-expanded',String(open));\n $('keyClear').hidden=!key;$('keyInput').placeholder=key?'已保存，填写可替换':'粘贴 API Key';\n}\nasync function connect(){\n const stamp=++revision;\n if($('keyRetry'))$('keyRetry').hidden=true;\n schema=null;$('fields').replaceChildren();$('previewform').hidden=false;$('ratio').disabled=true;configureResolution(null,false);lock(false);error();\n for(const slot of referenceSlots){slot.input.disabled=false;slot.input.removeAttribute('name');slot.caption.textContent='参考图 '+slot.number;slot.tile.removeAttribute('title')}\n if(!key){$('health').textContent='未设置密钥';panel(true);return false}\n $('health').textContent='检查密钥';\n try{\n  const s=await api('/api/schema');if(stamp!==revision)return false;\n  schema=s;setupFields(schema);$('health').textContent='可生成';active=read();lock(!!active);if(active)poll();\n  return true;\n }catch(e){if(stamp===revision){$('health').textContent='连接失败';error(e.message);panel(true);if($('keyRetry'))$('keyRetry').hidden=false}return false}\n}\nfunction clearTask(){\n revision++;clearTimeout(timer);finish();$('stage').textContent='等待生成';\n // Remove previews and any previously returned image URLs from the visible page.\n const box=el('div',undefined,'empty');box.append(el('span','▧'),el('strong','生成结果将在这里显示'));\n $('canvas').replaceChildren(box);$('canvas').classList.remove('filled');shown=false;\n}\n$('keyToggle').addEventListener('click',()=>{panel($('setup').hidden);if(!$('setup').hidden)$('keyInput').focus()});\n$('setup').addEventListener('submit',async ev=>{\n ev.preventDefault();\n const next=$('keyInput').value.trim();\n if(!/^[A-Za-z0-9_-]{16,128}$/.test(next)){error('请填写有效的 RunningHub API Key。');return}\n try{localStorage.setItem(keyName,next)}catch{error('浏览器不允许保存密钥。');return}\n if(key!==next){if(key)referenceSlots.forEach(slot=>slot.clear());clearTask();}\n key=next;$('keyInput').value='';panel(true);\n const ok=await connect();if(ok)panel(false);\n});\n$('keyClear').addEventListener('click',()=>{\n try{localStorage.removeItem(keyName)}catch{error('浏览器未能清除密钥。');return}\n key='';$('keyInput').value='';referenceSlots.forEach(slot=>slot.clear());clearTask();connect();$('keyInput').focus();\n});\n$('keyRetry')?.addEventListener('click',async()=>{if(await connect())panel(false)});\npanel(!key);connect();\n","/studio.css":":root{color-scheme:light;--ink:#172237;--muted:#52627a;--line:#dce4ef;--accent:#264dd9;--soft:#eff4ff;--paper:#fff;--bg:#f4f7fc;font:100%/1.55 system-ui,-apple-system,\"PingFang SC\",\"Microsoft YaHei\",sans-serif}*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at top right,#e1ebff,transparent 60%),var(--bg);color:var(--ink)}.shell{width:min(1180px,100% - 48px);margin:auto}header,footer,.cardtop,.brand{display:flex;align-items:center;gap:.65rem}header,footer,.cardtop{justify-content:space-between}header{padding:24px 0;border-bottom:1px solid var(--line)}.brand{font-weight:750}.logo{display:grid;place-items:center;background:#18399d;color:white;border-radius:10px;width:32px;height:32px;font-size:19px}.badge{border:1px solid var(--line);border-radius:20px;padding:.22rem .65rem;font-size:.82rem;white-space:nowrap;background:white;font-weight:650;color:#3a5174}.intro{padding:42px 0 25px}.eyebrow{color:#234aa5;font-size:.77rem;letter-spacing:.16em;font-weight:750}.intro h1{font-size:clamp(2rem,5vw,3.55rem);line-height:1.12;letter-spacing:-.04em;margin:9px 0 10px}.intro p,p{margin:0;color:var(--muted)}.desk{display:grid;grid-template-columns:minmax(0,405px) minmax(0,1fr);gap:20px;align-items:start}.card{background:var(--paper);border:1px solid var(--line);border-radius:21px;padding:22px;min-width:0;box-shadow:0 14px 38px #24365a0c}.cardtop{margin-bottom:18px}.card h2{margin:0;font-size:1.12rem}.field{display:grid;gap:7px;margin-bottom:15px;font-size:.88rem;font-weight:700;min-width:0}.field textarea,.field input:not([type=file]),.field select{font:inherit;font-weight:500;padding:11px;border:1px solid #bac9df;border-radius:10px;min-width:0;width:100%;background:#fff;color:var(--ink);font-size:1rem}.field textarea{min-height:110px;resize:vertical}.field select{appearance:none;padding-right:2rem;background-image:linear-gradient(45deg,transparent 50%,#4c6383 50%),linear-gradient(135deg,#4c6383 50%,transparent 50%);background-position:calc(100% - 17px) 50%,calc(100% - 12px) 50%;background-size:5px 5px;background-repeat:no-repeat}.field :disabled{color:var(--muted);background-color:#f5f7fb}.fine{margin-bottom:13px}button{cursor:pointer;font:inherit;font-weight:700;border-radius:10px;padding:9px 14px;min-height:44px}.primary{width:100%;border:0;background:var(--accent);color:#fff}.primary:disabled{background:#e3eaf8;color:#536582;cursor:not-allowed}.secondary{background:#fff;border:1px solid var(--line);margin-top:12px;color:var(--accent)}a{color:#234bc4;text-underline-offset:3px}a:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.canvas{border-radius:15px;background:#edf2fb;min-height:470px;display:grid;place-content:center;padding:18px;text-align:center}.empty span{display:grid;place-items:center;margin:0 auto 12px;border:1px solid #c3d3ef;background:#e5edfc;border-radius:18px;width:65px;height:65px;font-size:34px;color:#355aaa}.empty strong{display:block}.empty p{margin-top:7px;font-size:.87rem}.canvas.filled{place-content:stretch}.gallery{display:grid;gap:14px;align-content:start}.gallery figure{margin:0;padding:0}.gallery img{display:block;width:100%;max-height:700px;object-fit:contain;background:#e1e8f6;border-radius:10px;margin:0 auto 7px}.notice,#error{background:#eef3ff;border:1px solid #c8d8ff;border-radius:10px;padding:12px;margin-bottom:14px;color:#243b73;font-size:.88rem}.notice p{margin:4px 0;color:#3e567c}#error{background:#fff0ef;color:#882d24;border-color:#e9b6b0}footer{gap:8px;flex-wrap:wrap;padding:20px 0 30px;font-size:.79rem;color:var(--muted)}[hidden]{display:none!important}@media(max-width:760px){.shell{width:calc(100% - 28px)}header{padding:15px 0}.intro{padding:28px 0 17px}.desk{grid-template-columns:1fr;gap:14px}.card{padding:16px}.canvas{min-height:270px}.cardtop{margin-bottom:12px}}@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important}}\n.key-toggle{margin:0}.key-actions{display:flex;gap:8px;flex-wrap:wrap}.key-actions .secondary{margin:0}.notice .field{margin-bottom:9px}.notice .fine{margin-top:8px;margin-bottom:0}.intro h1{margin-top:0}\n\n.reference{min-inline-size:0;padding:0;border:0;margin:0 0 15px}\n.reference legend{padding:0;margin-bottom:8px;font-size:.88rem;font-weight:700}\n.reference-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}\n.reference-tile{position:relative;min-width:0;aspect-ratio:1/1}\n.reference-select{position:absolute;inset:0;display:grid;place-content:center;justify-items:center;gap:3px;overflow:hidden;border:1px dashed #a9b9d5;border-radius:10px;background:#f1f5fc;color:#35518d;cursor:pointer}\n.reference-input{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}\n.reference-input:focus-visible+.reference-select{outline:2px solid var(--accent);outline-offset:2px}\n.reference-input:disabled+.reference-select{cursor:not-allowed;background:#f5f6f9;color:#68768c;border-color:#d0d7e3}\n.reference-input:disabled+.reference-select .reference-plus{visibility:hidden}\n.reference-plus{font-size:1.45rem;line-height:1}\n.reference-caption{font-size:.76rem;white-space:nowrap}\n.reference-tile img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}\n.reference-tile.has-image .reference-caption{position:absolute;bottom:4px;left:4px;color:white;background:#172237d9;border-radius:5px;padding:1px 5px}\n.reference-remove{position:absolute;z-index:1;top:3px;right:3px;display:grid;place-items:center;width:36px;min-height:36px;padding:0;border:1px solid #dce4ef;background:#fff;color:var(--ink);line-height:1;font-size:1.15rem}\n\n.field small,.fine{font-size:.82rem;color:var(--muted);font-weight:500}\n\n.generation-pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}\n.generation-pair select{min-height:44px}\n\nmain{padding-top:18px}@media(max-width:760px){main{padding-top:14px}}\n"};
export default {fetch(req,env){return app(req,env,fetch,bundled)}};