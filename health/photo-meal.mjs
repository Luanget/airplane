import {requestResponses} from '../ai/client.mjs';
import {readChatModel} from '../ai/models.mjs';
import {PHOTO_MEAL_EVIDENCE,skillCatalog} from '../ai/skills.mjs';
import {localClock,localDate} from '../calendar.mjs';
import {jpeg} from './assistant.mjs';
import {nutrientKeys} from './contract.mjs';
import {addFood,makeId,round} from './core.mjs';

const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const text={type:'string'},number={type:'number'};
const nullable=schema=>({anyOf:[schema,{type:'null'}]});
const array=items=>({type:'array',items});
const units=['g','mL','份','个'],sources={label:'营养标签',menu:'商家标注',estimate:'份量估算'};
const item=object({name:text,amount:number,unit:{type:'string',enum:units},basisAmount:number,
 source:{type:'string',enum:Object.keys(sources)},images:array({type:'integer'}),
 nutrients:object(Object.fromEntries(nutrientKeys.map(key=>[key,nullable(number)])))});
const schema=object({name:text,note:text,order:nullable(object({merchant:nullable(text),dishes:array(text)})),items:array(item)});
const quantity=value=>Number.isFinite(value)&&value>=0&&value<=100000;
const description=value=>typeof value==='string'&&value.trim();
const formatAmount=value=>value.toLocaleString('zh-CN',{maximumFractionDigits:1});

export function resolvePhotoMeal(result,photoCount){
 if(!result||typeof result.note!=='string'||!Array.isArray(result.items))
  throw Error('没有收到可用的餐食估算，请重试。');
 if(!result.items.length||!description(result.name))
  throw Error(result.note.trim().slice(0,120)||'没有足够的证据估算热量，请补一张更清楚的照片。');
 const order=result.order;
 if(order!==null&&(!order||order.merchant!==null&&typeof order.merchant!=='string'||
  !Array.isArray(order.dishes)||!order.dishes.every(description)))
  throw Error('订单识别结果不完整，请重试。');
 const items=result.items.map(row=>{
  if(!description(row?.name)||!quantity(row.amount)||!row.amount||!quantity(row.basisAmount)||!row.basisAmount||
   !units.includes(row.unit)||!Object.hasOwn(sources,row.source)||!Array.isArray(row.images)||!row.images.length||
   row.images.some(i=>!Number.isSafeInteger(i)||i<1||i>photoCount)||
   !row.nutrients||nutrientKeys.some(key=>row.nutrients[key]!==null&&!quantity(row.nutrients[key])))
   throw Error('餐食份量或图片依据缺失，请重试。');
  const totals=Object.fromEntries(nutrientKeys.map(key=>[key,row.nutrients[key]===null?null:round(row.nutrients[key]*row.amount/row.basisAmount,2)]));
  return {...row,name:row.name.trim().slice(0,100),totals};
 });
 if(items.some(row=>row.totals.kcal===null))
  throw Error(result.note.trim().slice(0,120)||'有一项餐食的热量暂时无法估算，请补拍份量或标签。');
 const nutrition=Object.fromEntries(nutrientKeys.map(key=>[key,items.some(row=>row.totals[key]===null)?null:
  round(items.reduce((total,row)=>total+row.totals[key],0),2)]));
 if(nutrientKeys.some(key=>nutrition[key]!==null&&!quantity(nutrition[key])))
  throw Error('估出的热量或营养数值超出可记录范围，请核对照片份量。');
 return {name:result.name.trim().slice(0,100),note:result.note.trim(),order,items,nutrition,photoCount};
}

function photoInstructions(finance){
 const preferences=skillCatalog(finance).filter(skill=>skill.enabled&&skill.customized&&
  (skill.id==='photos'||Array.isArray(skill.relatedTo)&&skill.relatedTo.includes('photos')));
 return `你为 Airplane 的健康首页估算一餐，供用户确认。${PHOTO_MEAL_EVIDENCE}
订单信息只填写图片清楚显示的商家和实际点单明细，有就填，没看到就用 null。只估算一餐，不记账、不入库。若图组像多餐且无法区分，返回空 items 并说明该怎样补选。
按餐食项目给可食份量 amount 和单位，basisAmount 是营养参考量，两者使用同一个单位。标签 120 kcal/100g、实称 150g 时，amount 填 150，basisAmount 填 100，nutrients.kcal 保留 120。没有可靠标签时可拆主要成分估计，或用一份估值作为基准。应用计算各项热量和合计，输出里不要另加总计项目。每项 images 写所用的图片编号，从 1 开始。餐食名称要短，note 简述影响估算最大的份量、油、酱汁或漏拍项。`+
  (preferences.length?'\n补充参考已启用的本机照片 Skill，仅用于估算口径：'+
   preferences.map(skill=>[skill.name,skill.steps,skill.checks,skill.output].filter(Boolean).join(' · ')).join('\n'):'');
}

async function estimate(files,finance,signal){
 const images=new Set();
 for(const file of files){
  signal.throwIfAborted();
  images.add(await jpeg(file,{edge:1536,quality:.82,limit:1440000}));
 }
 signal.throwIfAborted();
 const model=readChatModel(finance);
 const content=Array.from(images,(image_url,index)=>[
  {type:'input_text',text:'图片 '+(index+1)},{type:'input_image',image_url,detail:'high'}
 ]).flat();
 const response=await requestResponses({
  model:model.id,store:false,reasoning:{effort:'medium'},instructions:photoInstructions(finance),
  input:[{role:'user',content}],
  text:{format:{type:'json_schema',name:'photo_meal_estimate',strict:true,schema}}
 },{signal});
 const output=response.output?.flatMap(row=>row.content??[]).find(part=>part.type==='output_text')?.text;
 let meal;
 try{meal=JSON.parse(output);}catch{throw Error('没有收到可用的餐食估算，请重试。');}
 return resolvePhotoMeal(meal,images.size);
}

export function attachPhotoMeal(input,sheet,{getState,commit,finance}){
 const status=sheet.querySelector('output'),form=sheet.querySelector('form'),confirm=form.querySelector('[type=submit]');
 const retry=sheet.querySelector('[data-photo-retry]'),keyLink=sheet.querySelector('[data-photo-key]');
 const more=sheet.querySelector('[data-photo-more]'),count=sheet.querySelector('[data-photo-count]');
 const orderSummary=sheet.querySelector('[data-photo-order]'),items=sheet.querySelector('[data-photo-items]');
 const details=items.closest('details');
 let controller,files=[],candidate,saving=false;
 function close(){if(!saving)sheet.close();}
 sheet.querySelector('[data-photo-dismiss]').onclick=close;
 sheet.addEventListener('close',()=>{
  controller?.abort();controller=null;candidate=null;files=[];
  const toast=sheet.querySelector('#toast');
  if(toast)document.body.append(toast);
 });
 sheet.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
 async function recognize(){
  controller?.abort();
  const request=new AbortController();
  controller=request;candidate=null;
  form.hidden=true;details.open=false;retry.hidden=true;keyLink.hidden=true;
  count.textContent='已选 '+files.length+' 张';
  status.textContent='正在合并订单和食物照片…';
  try{
   const meal=await estimate(files,finance,request.signal);
   if(controller!==request||!sheet.open)return;
   const date=localDate(),time=localClock(),hour=Number(time.slice(0,2));
   candidate={meal,id:makeId('photo-meal'),date,time};
   form.elements.name.value=meal.name;
   form.elements.kcal.value=Math.round(meal.nutrition.kcal);
   form.elements.meal.value=hour<10?'早餐':hour<15?'午餐':hour<21?'晚餐':'加餐';
   count.textContent='依据 '+meal.photoCount+' 张照片';
   status.textContent='今天 · 热量估算'+(meal.note?' · '+meal.note.slice(0,120):'');
   orderSummary.hidden=!meal.order?.dishes.length;
   orderSummary.textContent=meal.order?.dishes.length?
    [description(meal.order.merchant),meal.order.dishes.join('、')].filter(Boolean).join(' · '):'';
   items.replaceChildren(...meal.items.map(row=>{
    const li=document.createElement('li');
    li.textContent=[row.name,formatAmount(row.amount)+' '+row.unit,formatAmount(row.totals.kcal)+' kcal',
     sources[row.source]+'（图 '+[...new Set(row.images)].join('、')+'）'].join(' · ');
    return li;
   }));
   form.hidden=false;
  }catch(error){
   if(request.signal.aborted||!sheet.open)return;
   status.textContent=error.message;
   retry.hidden=false;keyLink.hidden=!error.keyIssue||error.keyIssue==='storage';
  }
 }
 function choose(event){
  const field=event.currentTarget,selected=[...field.files];
  field.value='';
  if(!selected.length||saving)return;
  files=[...files,...selected];
  if(!sheet.open)sheet.showModal();
  void recognize();
 }
 input.onchange=more.onchange=choose;
 retry.onclick=()=>void recognize();
 form.onsubmit=async event=>{
  event.preventDefault();
  if(!candidate||saving||!form.reportValidity())return;
  const {meal,id,date,time}=candidate;
  const next=structuredClone(getState()),kcal=form.elements.kcal.valueAsNumber;
  saving=true;confirm.disabled=true;
  try{
   const assumptions=[meal.note,...meal.items.map(row=>row.name+' '+formatAmount(row.amount)+row.unit+
    ' '+formatAmount(row.totals.kcal)+'kcal')].filter(Boolean).join('；');
   addFood(next,{...meal.nutrition,kcal,date,time,name:form.elements.name.value,meal:form.elements.meal.value,
    portion:'照片估算',quality:'estimated',uncertainty:assumptions.slice(0,240),amount:1,amountUnit:'份'},undefined,id);
   await commit(next,'已记入今日饮食');
   sheet.close();
  }catch(error){status.textContent=error.message;}
  finally{confirm.disabled=false;saving=false;}
 };
}
