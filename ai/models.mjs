import {CHAT_MODELS,MODEL} from './responses.mjs';

export const CHAT_MODEL_KEY='airplane-ai-model-v1';
const defaultModel=CHAT_MODELS.find(model=>model.id===MODEL);

export function manualChatModel(storage=localStorage){
 const id=storage.getItem(CHAT_MODEL_KEY);
 return CHAT_MODELS.find(model=>model.id===id)??null;
}
export function readChatModel(storage=localStorage){return manualChatModel(storage)??defaultModel;}

export function saveChatModel(storage,id){
 if(id==='auto')storage.removeItem(CHAT_MODEL_KEY);
 else storage.setItem(CHAT_MODEL_KEY,id);
}

export function mountModelSettings(panel,storage){
 const options=panel.querySelector('[data-model-options]'),current=panel.querySelector('[data-current-model]');
 const status=panel.querySelector('output');
 const defaultChoice={id:'auto',name:'自动',title:'自动 · Sol'};
 const choices=[defaultChoice,...CHAT_MODELS];
 const buttons=choices.map(model=>{
  const button=document.createElement('button');
  button.type='button';button.textContent=model.name;
  button.onclick=()=>{
   try{saveChatModel(storage,model.id);refresh();status.textContent='';}
   catch{status.textContent='无法保存所选模型，请检查本机存储。';}
  };
  return button;
 });
 function refresh(){
  const active=manualChatModel(storage)??defaultChoice;
  current.textContent=active.title;
  buttons.forEach((button,index)=>button.setAttribute('aria-pressed',String(choices[index]===active)));
 }
 options.replaceChildren(...buttons);
 refresh();
 return refresh;
}

export function planNativeModel(storage){
 const manual=manualChatModel(storage);
 return manual?{model:manual.id,modelPolicy:{mode:'manual',reason:'用户指定'}}:
  {model:MODEL,modelPolicy:{mode:'auto',reason:'默认 Sol'}};
}

export function advanceModelPolicy(run){
 if(run.modelPolicy?.mode!=='auto'||run.model===MODEL)return false;
 // Old pending tasks can move models at a request boundary using their saved
 // tool receipts. Encrypted reasoning from the older model stays in the journal.
 const previousModel=run.model;
 run.model=MODEL;
 run.modelPolicy={...run.modelPolicy,previousModel,reasoningFrom:run.input.length,reason:'自动模式已更新为 Sol'};
 return true;
}
