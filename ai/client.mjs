import {requestMetric} from './task-log.mjs';
import {modelRates} from './usage.mjs';
import {OPENAI_URL,modelRequest,parseResult,pendingLedgerRead} from './responses.mjs';
import {readResponseStream,ResponseStreamError} from './stream.mjs';
import {readKey,importKey,forgetKey} from './keys.mjs';
import {localDate} from '../calendar.mjs';
import {readChatModel} from './models.mjs';
import {recordUsage} from './usage.mjs';

const keyFields=`  <p>用自己的 OpenAI Key 调用选定模型。Key 加密保存在本机。</p>
  <label>OpenAI API Key<input name="key" type="password" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="sk-…"></label>
  <label>或选择仅包含 Key 的文本文件<input name="file" type="file" accept=".txt,text/plain"></label>
  <output role="status"></output>
  <div class="ai-actions"><button type="submit">保存 Key</button><button type="button" data-check>发送连接测试</button><button type="button" data-remove>移除本机 Key</button></div>`;

export function bindKeyForm(form,onSaved=()=>{}) {
 const out=form.querySelector('output');
 form.onsubmit=async e=>{
  e.preventDefault();
  try{
   const file=form.elements.file.files[0],typed=form.elements.key.value.trim();
   if(file&&typed)throw Error('请选择一种导入方式');
   if(file?.size>8192)throw Error('请选择仅包含一行 Key 的文本文件');
   await importKey(file?await file.text():typed);
   form.reset();out.textContent='已保存 Key';onSaved();
  }catch(err){out.textContent=err.message;}
 };
 form.querySelector('[data-remove]').onclick=async()=>{
  try{await forgetKey();form.reset();out.textContent='已移除本机 Key';}
  catch{out.textContent='无法移除 Key，请检查浏览器存储';}
 };
 const check=form.querySelector('[data-check]');
 check.onclick=async()=>{
  check.disabled=true;
  try{
   const model=readChatModel();
   out.textContent='正在测试 '+model.title+'…';
   const result=await recognize({mode:'chat',date:localDate(),history:[],photo:null,text:'这是连接测试，请回复「连接正常」。'},{model:model.id});
   out.textContent=model.title+' · '+result.reply;
  }catch(err){out.textContent=err.message;}
  finally{check.disabled=false;}
 };
 return out;
}
export function mountKeyForm(form) {
 form.innerHTML=keyFields;
 return bindKeyForm(form);
}

export async function readDeviceKey(){
 try{return await readKey();}
 catch{throw Object.assign(Error('暂时无法读取本机 API Key，请重试。'),{keyIssue:'storage'});}
}

const safeToken=value=>typeof value==='string'&&/^[A-Za-z0-9_.\[\]-]{1,100}$/.test(value)&&!value.startsWith('sk-')?value:null;

function apiError(response,body,model){
 const provider=body?.error;
 const code=safeToken(provider?.code),type=safeToken(provider?.type),parameter=safeToken(provider?.param);
 const id=safeToken(response.headers.get('x-request-id'));
 const invalidReplay=response.status===400&&(
  ['invalid_encrypted_content','missing_reasoning_item'].includes(code)||
  /(?:encrypted_content|reasoning).*?(?:invalid|not valid|could not be verified)|without its required ['"\x60]?reasoning|no tool call found for function call output/i.test(provider?.message??'')||
  /^input\[\d+\]\.encrypted_content$/.test(parameter??''));
 const causes={
  invalid_encrypted_content:'OpenAI 无法读取本轮保存的推理上下文',
  missing_reasoning_item:'OpenAI 拒绝继续本轮的工具上下文',
  context_length_exceeded:'本轮内容超过模型能处理的范围，请缩小本轮查询范围',
  invalid_json_schema:'OpenAI 拒绝了当前版本的输出格式，请更新 Airplane',
  insufficient_quota:'此 Key 所属项目的 API 额度或余额不足',
  credit_balance_exhausted:'此 Key 所属组织的预付余额已用完',
  organization_usage_limit_exceeded:'此 Key 所属组织已达到 API 使用额度',
  organization_spend_limit_exceeded:'此 Key 所属组织已达到支出上限',
  project_spend_limit_exceeded:'此 Key 所属项目已达到支出上限',
  model_not_found:'当前项目无法访问 '+model+'，请核对模型权限或切换模型',
  unsupported_country_region_territory:'OpenAI 拒绝了当前网络所在地区的 API 请求'
 };
 const errors={
  400:'OpenAI 拒绝了请求参数',401:'OpenAI 未接受这个 Key，请核对并重新导入',
  403:'OpenAI 拒绝了当前 Key 的访问，请核对项目权限',
  404:'当前项目无法访问 '+model,429:'OpenAI 触发本项目的额度或频率限制'
 };
 const reason=Object.hasOwn(causes,code)?causes[code]:errors[response.status]??'OpenAI 暂时无法处理请求';
 const details=['HTTP '+response.status,parameter&&'参数 '+parameter,code&&'错误码 '+code,id&&'请求 ID '+id].filter(Boolean);
 return Object.assign(Error(reason+'（'+details.join('，')+'）。'),{status:response.status,invalidReplay,...(response.status===401?{keyIssue:'rejected'}:{}),
  responseError:{status:response.status,code,type,parameter,requestId:id}});
}

export async function recognize(input,{onMetric,rates,onReply,onTool,signal,...options}={}){
 const body=await requestResponses(modelRequest(input,options),{onMetric,rates,onReply,onTool,signal});
 try{
  const call=pendingLedgerRead(body,options);
  if(call){
   if(!options.allowRead)throw Error();
   return {call};
  }
  return parseResult(body,input,options);
 }catch{throw Error('已收到 OpenAI 响应，但无法读取回复或候选格式。');}
}

export async function requestResponses(request,{onMetric,rates,...options}={}){
 const metric={rates,started:performance.now()};
 try{return await send({...request,stream:true},options,metric);}
 catch(error){metric.error=error;throw error;}
 finally{
  if(metric.model&&onMetric){
   try{await onMetric(requestMetric({...metric,servedModel:metric.body?.model,elapsedMs:performance.now()-metric.started}));}catch{}
  }
 }
}

async function send(request,{signal,onReply,onTool},metric){
 if(!navigator.onLine)throw Error('目前离线，手动录入仍可用');
 const key=await readDeviceKey();
 if(!key)throw Object.assign(Error('此设备尚未设置 OpenAI API Key。'),{keyIssue:'missing'});
 const serialized=JSON.stringify(request);
 metric.bytes=new TextEncoder().encode(serialized).length;
 const controller=new AbortController(),cancel=()=>controller.abort();
 if(signal?.aborted)cancel();
 signal?.addEventListener('abort',cancel,{once:true});
 let timedOut=false,receivedEvent=false,timeout;
 const waitForData=()=>{
  clearTimeout(timeout);
  timeout=setTimeout(()=>{timedOut=true;cancel();},60000);
 };
 waitForData();
 let response,body;
 try{
  metric.model=request.model;
  response=await fetch(OPENAI_URL,{method:'POST',cache:'no-store',credentials:'omit',
   referrerPolicy:'no-referrer',redirect:'error',signal:controller.signal,
   headers:{Authorization:'Bearer '+key,'Content-Type':'application/json',Accept:'text/event-stream'},body:serialized});
  if(response.ok&&response.headers.get('content-type')?.includes('text/event-stream')){
   body=await readResponseStream(response,{onReply,onTool,plain:!request.text?.format,onActivity:()=>{
    receivedEvent=true;waitForData();
   }});
  }else{
   body=await response.json().catch(err=>{
    if(response.ok||controller.signal.aborted)throw err;
    return null;
   });
  }
 }catch(err){
  if(timedOut)throw Error(receivedEvent?'OpenAI 回复中断，60 秒没有收到新内容。原消息仍在，可以重试。':
   '等待 OpenAI 开始回复超时。原消息仍在，可以重试。');
  if(signal?.aborted)throw Error('已停止等待 OpenAI 回复。');
  if(err instanceof ResponseStreamError)throw err;
  if(err instanceof SyntaxError)throw Error('收到的 OpenAI 响应格式不正确，请重试。');
  throw Error('浏览器未能读取 OpenAI 响应。请检查网络后继续原任务。');
 }finally{
  clearTimeout(timeout);signal?.removeEventListener('abort',cancel);
 }
 metric.body=body;metric.httpStatus=response.status;
 if(!response.ok)throw apiError(response,body,request.model);
 void recordUsage(body,request.model,metric.rates??modelRates(globalThis.localStorage)).then(saved=>{
  if(saved)window.dispatchEvent(new Event('airplane-ai-usage'));
 }).catch(()=>{});
 if(body?.status==='incomplete')throw Error('OpenAI 返回了未完成的响应。可以重试，原账本数据仍保留。');
 if(body?.status==='failed')throw Error('OpenAI 在生成回复时失败，请稍后重试。');
 return body;
}
