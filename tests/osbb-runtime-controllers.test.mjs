import test from 'node:test';
import assert from 'node:assert/strict';
import { createOsbbElevatorController } from '../src/osbb-elevator-controller.js';
import { createOsbbRuntimeController } from '../src/osbb-runtime-controller.js';

test('elevator controller loads, adds and persists monthly entries', async () => {
  const values=new Map(); let saved; let published=[];
  const controller=createOsbbElevatorController({document:{getElementById:()=>({className:'',innerHTML:''})},storage:{},isPreview:false,
    getMonth:()=>({year:2026,month:7}),now:()=>new Date(2026,7,10),getAuthor:()=> 'Олена',readOffline:()=>[],writeOffline:(_s,k,v)=>values.set(k,v),
    fetchMonth:async()=>({data:null,error:null}),writeMonth:async row=>{saved=row;return{error:null};},render(){},showToast(){},
    onEntriesChanged:value=>{published=value;}});
  assert.ok(await controller.add('2026-08-08','Перевірив двері'));
  assert.equal(published[0].createdBy,'Олена'); assert.equal(saved.month_key,'2026-7'); assert.ok(values.has('elevator_2026_7'));
});

test('backdated elevator visits merge into the selected month and can be retried', async () => {
  const current = { id:'current', day:1, text:'Грудневий візит' };
  const previous = { id:'previous', day:10, text:'Попередній запис' };
  const months = new Map([['2026-11', [current]], ['2026-10', [previous]]]);
  const toast = [];
  let month = 11;
  let visible = [];
  let writes = 0;
  let failRead = false;
  const controller = createOsbbElevatorController({
    document:{getElementById:()=>null}, storage:{}, isPreview:false,
    getMonth:()=>({year:2026,month}), now:()=>new Date(2026,11,1,10), getAuthor:()=> 'Олена',
    readOffline:()=>null, writeOffline(){}, render(){}, showToast:message=>toast.push(message), warn(){},
    fetchMonth:async key=>failRead ? {data:null,error:{code:'FETCH_ERROR'}} : {data:{data:months.get(key),updated_at:String(writes)},error:null},
    writeMonth:async (row, previousVersion)=>{
      assert.equal(previousVersion, String(writes));
      writes += 1;
      if (writes === 1) {
        months.set(row.month_key,[previous,{id:'concurrent',day:20,text:'Одночасний запис'}]);
        return {error:null,conflict:true};
      }
      months.set(row.month_key,row.data);
      return {error:writes === 2 ? {code:'FETCH_ERROR'} : null};
    },
    onEntriesChanged:value=>{visible=value;},
  });

  await controller.init();
  failRead = true;
  assert.equal(await controller.add('2026-11-30', 'Перевірив кабіну'), null);
  assert.equal(writes, 0);
  assert.match(toast.at(-1), /Не вдалося зберегти/);
  failRead = false;
  assert.equal(await controller.add('2026-11-30', 'Перевірив кабіну'), null);
  assert.ok(await controller.add('2026-11-30', 'Перевірив кабіну'));
  assert.equal(writes, 2);
  assert.deepEqual(visible.map(item=>item.id), ['current']);
  assert.deepEqual(months.get('2026-10').map(item=>item.day), [10,20,30]);
  assert.equal(months.get('2026-11').length, 1);
  month = 10;
  await controller.init();
  assert.deepEqual(visible.map(item=>item.day), [10,20,30]);
});

test('runtime controller gates tabs and runs the selected loader', async () => {
  const elements=new Map(); const element=()=>({classList:{toggle(){}},toggleAttribute(){},setAttribute(){},style:{}});
  const document={activeElement:null,getElementById:id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);}};
  let loaded=0,tab=''; const runtime=createOsbbRuntimeController({document,window:{addEventListener(){}},navigator:{onLine:true},isPreview:true,
    tabs:['dispatcher','tabel'],initialTab:'dispatcher',isTabAllowed:value=>value!=='tabel',isDispatcher:()=>true,requestShiftPin(){},
    getSelectedMonth:()=>({year:2026,month:7}),loadPhotos:async()=>{},updateToday(){},loadDashboard:async()=>{},
    loaders:{dispatcher:async()=>{loaded++;}},setSyncStatus(){},showToast(){},subscriptions:[],onTabChanged:value=>{tab=value;}});
  assert.equal(runtime.requestTab('tabel'),false); assert.equal(runtime.setTab('dispatcher'),true); await Promise.resolve();
  assert.equal(tab,'dispatcher'); assert.equal(loaded,1);
});

test('runtime calendar publishes a valid month before loading active data', async () => {
  const order=[]; const runtime=createOsbbRuntimeController({document:{getElementById:()=>null,activeElement:null},window:{addEventListener(){}},navigator:{onLine:true},
    isPreview:true,tabs:['dispatcher'],initialTab:'dispatcher',isTabAllowed:()=>true,isDispatcher:()=>true,requestShiftPin(){},
    getSelectedMonth:()=>({year:2026,month:7}),onMonthChanged:()=>order.push('month'),loadPhotos:async()=>order.push('photos'),
    updateToday:()=>order.push('today'),loadDashboard:async()=>order.push('dashboard'),loaders:{dispatcher:async()=>order.push('loader')},setSyncStatus(){},showToast(){},subscriptions:[]});
  await runtime.initCalendar(); assert.deepEqual(order,['month','photos','today','loader','dashboard']);
});

test('runtime verifies the shifts PIN once on entry and publishes it for later actions', () => {
  const element=()=>({classList:{toggle(){}},toggleAttribute(){},setAttribute(){}});
  const document={activeElement:null,getElementById:()=>element()};
  let promptCount=0, authorizedPin='', activeTab='garbage';
  const runtime=createOsbbRuntimeController({document,window:{addEventListener(){}},navigator:{onLine:true},isPreview:true,
    tabs:['garbage','shifts'],initialTab:'garbage',isTabAllowed:()=>true,isDispatcher:()=>true,
    requestShiftPin:callback=>{promptCount++;callback('4321');},onShiftAuthorized:pin=>{authorizedPin=pin;},
    onTabChanged:tab=>{activeTab=tab;},getSelectedMonth:()=>({year:2026,month:7}),loadPhotos:async()=>{},updateToday(){},
    loadDashboard:async()=>{},loaders:{},setSyncStatus(){},showToast(){},subscriptions:[]});
  assert.equal(runtime.requestTab('shifts'),true);
  assert.equal(runtime.requestTab('shifts'),true);
  assert.equal(promptCount,1);
  assert.equal(authorizedPin,'4321');
  assert.equal(activeTab,'shifts');
});
