import assert from 'node:assert/strict';
import test from 'node:test';
import {resolvePhotoMeal} from '../health/photo-meal.mjs';
import {PHOTO_MEAL_EVIDENCE,skillCatalog} from '../ai/skills.mjs';

const label={name:'合成冷藏饭',amount:150,unit:'g',basisAmount:100,source:'label',images:[1,2],
 nutrients:{kcal:130,protein:3,carbs:28,fat:.3,sodium:9}};
const measured={name:'合成鸡肉和酱汁',amount:1,unit:'份',basisAmount:1,source:'estimate',images:[2],
 nutrients:{kcal:285,protein:23,carbs:3,fat:18,sodium:null}};
const result={name:'合成鸡肉饭',note:'按照片估计酱汁用量。',
 order:{merchant:'合成店',dishes:['鸡肉饭，少饭']},items:[label,measured]};

test('the photo meal sums measured and estimated portions, keeping unknown nutrition unknown',()=>{
 const meal=resolvePhotoMeal(result,2);
 assert.deepEqual(meal.items.map(row=>row.totals.kcal),[195,285]);
 assert.deepEqual(meal.nutrition,{kcal:480,protein:27.5,carbs:45,fat:18.45,sodium:null});
 assert.deepEqual(meal.order.dishes,['鸡肉饭，少饭']);
 assert.deepEqual(resolvePhotoMeal({...result,order:null},2).nutrition,meal.nutrition);
});

test('an unresolved part of the meal, invalid portion, or missing image is not counted as zero',()=>{
 assert.throws(()=>resolvePhotoMeal({...result,items:[{...label,basisAmount:0}]},2),/份量/);
 assert.throws(()=>resolvePhotoMeal(result,1),/图片/);
 assert.throws(()=>resolvePhotoMeal({...result,note:'请补一张标签',items:[]},2),/请补一张标签/);
 assert.throws(()=>resolvePhotoMeal({...result,note:'请补一张份量图',
  items:[label,{...measured,nutrients:{...measured.nutrients,kcal:null}}]},2),/请补一张份量图/);
});

test('the photo Skill shares the evidence order and point-estimate rule',()=>{
 const photoSkill=skillCatalog({getItem:()=>null}).find(skill=>skill.id==='photos');
 assert.equal(photoSkill.version,3);
 assert.equal(photoSkill.steps,PHOTO_MEAL_EVIDENCE);
 assert.match(photoSkill.steps,/不同角度合并/);
 assert.match(photoSkill.steps,/可修改的单点估算/);
});
