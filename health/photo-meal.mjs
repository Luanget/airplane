import {requestResponses} from '../ai/client.mjs';
import {planNativeModel} from '../ai/models.mjs';
import {localClock,localDate} from '../calendar.mjs';
import {jpeg} from './assistant.mjs';
import {nutrientKeys} from './contract.mjs';
import {addFood,makeId} from './core.mjs';

const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const amount={anyOf:[{type:'number'},{type:'null'}]};
const schema=object({name:{type:'string'},note:{type:'string'},
 ...Object.fromEntries(nutrientKeys.map(key=>[key,amount]))});

async function estimate(file,finance,signal){
 const image_url=await jpeg(file);
 signal.throwIfAborted();
 const {model}=planNativeModel(finance,{attachments:[file]});
 const response=await requestResponses({
  model,store:false,reasoning:{effort:'low'},
  instructions:'仅根据当前照片估算画面中这份餐食的整份热量与营养。用短名称，热量用 kcal，蛋白质、碳水和脂肪用克，钠用毫克。不要假设用户吃过。份量或烹调方式不确定时在 note 简述。不能判断的数值填 null，无法识别食物时名称留空。',
  input:[{role:'user',content:[{type:'input_image',image_url,detail:'auto'}]}],
  text:{format:{type:'json_schema',name:'photo_meal_estimate',strict:true,schema}}
 },{signal});
 const output=response.output?.flatMap(row=>row.content??[]).find(part=>part.type==='output_text')?.text;
 let meal;
 try{meal=JSON.parse(output);}catch{throw Error('没有收到可用的餐食估算，请换张照片重试。');}
 if(typeof meal?.name!=='string'||!meal.name.trim()||typeof meal.note!=='string'||meal.kcal===null||
  nutrientKeys.some(key=>meal[key]!==null&&(!Number.isFinite(meal[key])||meal[key]<0||meal[key]>100000)))
  throw Error('这张照片暂时无法估算热量，请换张更清楚的照片。');
 return meal;
}

export function attachPhotoMeal(input,sheet,{getState,commit,finance}){
 const status=sheet.querySelector('output'),form=sheet.querySelector('form'),confirm=form.querySelector('[type=submit]');
 const retry=sheet.querySelector('[data-photo-retry]'),keyLink=sheet.querySelector('[data-photo-key]');
 let controller,file,candidate,saving=false;
 function close(){if(!saving)sheet.close();}
 sheet.querySelector('[data-photo-dismiss]').onclick=close;
 sheet.addEventListener('close',()=>{
  controller?.abort();controller=null;candidate=null;file=null;
  const toast=sheet.querySelector('#toast');
  if(toast)document.body.append(toast);
 });
 sheet.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
 async function recognize(){
  controller?.abort();
  const request=new AbortController();
  controller=request;candidate=null;
  form.hidden=true;retry.hidden=true;keyLink.hidden=true;
  status.textContent='正在估算照片里的热量…';
  try{
   const meal=await estimate(file,finance,request.signal);
   if(controller!==request||!sheet.open)return;
   const date=localDate(),time=localClock(),hour=Number(time.slice(0,2));
   candidate={meal,id:makeId('photo-meal'),date,time};
   form.elements.name.value=meal.name.trim().slice(0,100);
   form.elements.kcal.value=Math.round(meal.kcal);
   form.elements.meal.value=hour<10?'早餐':hour<15?'午餐':hour<21?'晚餐':'加餐';
   status.textContent='今天 · 照片估算'+(meal.note.trim()?' · '+meal.note.trim().slice(0,120):'');
   form.hidden=false;
  }catch(error){
   if(request.signal.aborted||!sheet.open)return;
   status.textContent=error.message;
   retry.hidden=false;keyLink.hidden=!error.keyIssue||error.keyIssue==='storage';
  }
 }
 input.onchange=()=>{
  const selected=input.files[0];input.value='';
  if(!selected)return;
  file=selected;
  if(!sheet.open)sheet.showModal();
  void recognize();
 };
 retry.onclick=()=>void recognize();
 form.onsubmit=async event=>{
  event.preventDefault();
  if(!candidate||saving||!form.reportValidity())return;
  const {meal,id,date,time}=candidate;
  const next=structuredClone(getState()),kcal=form.elements.kcal.valueAsNumber;
  saving=true;confirm.disabled=true;
  try{
   const nutrition=Object.fromEntries(nutrientKeys.map(key=>[key,key==='kcal'?kcal:meal[key]]));
   addFood(next,{...nutrition,date,time,name:form.elements.name.value,meal:form.elements.meal.value,
    portion:'照片估算',quality:'estimated',uncertainty:meal.note.trim().slice(0,240),amount:1,amountUnit:'份'},undefined,id);
   await commit(next,'已记入今日饮食');
   sheet.close();
  }catch(error){status.textContent=error.message;}
  finally{confirm.disabled=false;saving=false;}
 };
}
