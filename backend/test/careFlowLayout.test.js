const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const staffRequire=require('node:module').createRequire(path.join(__dirname,'../../staff/package.json'));
const React=staffRequire('react'),{renderToStaticMarkup}=staffRequire('react-dom/server');
const nextServiceModule={module:{exports:{}},require:()=>React};
vm.runInNewContext(require('esbuild').transformSync(fs.readFileSync(path.join(__dirname,'../../staff/src/components/NextMedicalAssistance.jsx'),'utf8'),{loader:'jsx',format:'cjs'}).code,nextServiceModule);
const config=require('../../shared/careFlow.cjs');
function handoff(){
  const ctx={module:{exports:{}},require:name=>name==='react'?React:name.endsWith('careFlow.cjs')?config:require('../../shared/annualBookingPlan.cjs')};
  vm.runInNewContext(require('esbuild').transformSync(fs.readFileSync(path.join(__dirname,'../../staff/src/components/CareFlowHandoff.jsx'),'utf8'),{loader:'jsx',format:'cjs'}).code,ctx);
  return ctx.module.exports.default;
}
function examinations(){
  const ctx={module:{exports:{}},require:()=>React};
  vm.runInNewContext(require('esbuild').transformSync(fs.readFileSync(path.join(__dirname,'../../staff/src/components/CareFlowExaminations.jsx'),'utf8'),{loader:'jsx',format:'cjs'}).code,ctx);
  return ctx.module.exports;
}
test('提交成功通知父弹窗关闭刷新，失败不关闭也不清空填写',async()=>{
  for(const fails of [false,true]){
    const data={_id:'flow',revision:1,state:{stage:'execute',people:{medicalAssistant:{id:'a',role:'medicalAssistant'}},data:{advisor:{text:''},execute:{text:'专家已确认'}},returns:[]},reports:[],events:[]};
    let n=0,closed=0,cleared=0;
    const fakeReact={...React,useEffect:()=>{},useRef:()=>({current:null}),useState:init=>{const i=n++;return [i===0?data:i===5?true:init,v=>{if(i===3&&Object.keys(v).length===0)cleared++}];}};
    const api={action:async()=>{if(fails)throw Error('缺少内容');return {data:{...data,state:{...data.state,stage:'upload'}}}},get:async()=>({data})};
    const ctx={module:{exports:{}},require:name=>name.endsWith('DateField.jsx')?'input':name==='react'?fakeReact:name==='../api'?{careFlowAPI:api}:name==='./CareFlowExaminations'?examinations():name.includes('/shared/')?require(path.join(__dirname,'../../shared',path.basename(name))):()=>null};
    vm.runInNewContext(require('esbuild').transformSync(fs.readFileSync(path.join(__dirname,'../../staff/src/components/CareFlowCard.jsx'),'utf8'),{loader:'jsx',format:'cjs'}).code,ctx);
    const tree=ctx.module.exports.default({task:{_id:'task'},staff:{_id:'a',role:'medicalAssistant'},onCompleted:()=>closed++});
    let submit;const walk=node=>{if(!node||typeof node!=='object')return;if(Array.isArray(node)){node.forEach(walk);return;}if(node.type==='button'&&node.props.children==='完成本环节，交下一步')submit=node;walk(node.props?.children)};
    walk(tree);await submit.props.onClick();assert.equal(closed,fails?0:1);assert.equal(cleared,fails?0:1);
  }
});
test('误增项目可删除，原项目和已提交项目不可删除，其他填写内容不变',()=>{
  const rows=[{id:'exam-0',title:'原检查'},{id:'added-saved',title:'已提交',confirmedAt:'2026-09-23'},{id:'added-draft',title:'误点'},{id:'added-keep',title:'保留填写',note:'已填写'}];
  let result;const tree=examinations().default({rows,onChange:v=>{result=v}});
  const buttons=[];const walk=node=>{if(!node||typeof node!=='object')return;if(Array.isArray(node)){node.forEach(walk);return;}if(node.type==='button'&&node.props.children==='删除新增项目')buttons.push(node);walk(node.props?.children)};
  walk(tree);assert.equal(buttons.length,2);buttons[0].props.onClick();
  assert.deepEqual(result,[rows[0],rows[1],rows[3]]);assert.equal(rows.length,4);
});
function render(stage,own=true,viewer,patch={}){
  const role=config.roles[stage],staff=viewer || {_id:own?role:'other',role};
  const people=Object.fromEntries([...new Set(Object.values(config.roles))].map(role=>[role,{id:role,role,name:role}]));
  const data={_id:'flow',revision:1,patientId:'patient',reports:[],assistants:[],events:[],state:{stage,title:'测试事项',people,returns:[],data:{advisor:{text:'医院：医院甲\n科室：内科\n原因：既往结果需核对\n项目：复诊'},draft:{content:'顾问待审核的草稿',date:''},upload:{reportIds:[]}}}};
  Object.assign(data.state,patch);
  let n=0;const fakeReact={...React,useEffect:()=>{},useState:init=>[n++===0?data:typeof init==='function'?init():init,()=>{}]};
  const ctx={module:{exports:{}},require:name=>name.endsWith('DateField.jsx')?'input':name==='react'?fakeReact:name==='../utils/date'?{formatChineseDateTime:()=>''}:name==='./NextMedicalAssistance'?nextServiceModule.module.exports:name==='./AssistanceTemplateField'?{AssistanceTemplateSummary:()=>null}:name==='./CareFlowReviewEvidence'?()=>null:name==='./CareFlowReportUploads'?()=>null:name==='./CareFlowHandoff'?handoff():name==='./CareFlowExaminations'?examinations():name==='../api'?{careFlowAPI:{}}:name.includes('/shared/')?require(path.join(__dirname,'../../shared',path.basename(name))):{}};
  vm.runInNewContext(require('esbuild').transformSync(fs.readFileSync(path.join(__dirname,'../../staff/src/components/CareFlowCard.jsx'),'utf8'),{loader:'jsx',format:'cjs'}).code,ctx);
  return renderToStaticMarkup(React.createElement(ctx.module.exports.default,{task:{_id:'task'},staff}));
}
for(const stage of config.stages)test(`实际组件渲染 ${stage}，显示交接与留痕，无编辑删除`,()=>{
  const html=render(stage);assert.ok(html.includes('就医目的与专家沟通'));assert.ok(html.includes('完整流转及修订记录'));
  assert.ok(!html.includes('>删除<'));assert.ok(!html.includes('>编辑<'));
  if(stage!=='advisor'){
    assert.ok(html.includes('aria-label="退回修订"'));
    assert.ok(html.includes('①选择退回环节和负责人'));
    assert.ok(html.indexOf('aria-label="退回修订"')>html.indexOf('就医目的与专家沟通'));
    assert.match(html,/<details aria-label="退回修订"/);
    assert.ok(!html.includes('<details open="" aria-label="退回修订"'));
    assert.ok(html.indexOf('预约与现场待办')<html.indexOf('就医目的与专家沟通'));
    assert.ok(!html.includes('<summary>退回'));
  }
  if(stage==='review')assert.ok(html.includes('审核通过，生成随访任务并结束服务'));
});
test('其他参与人只读，不能提交或回退当前阶段',()=>{const html=render('execute',false);assert.ok(html.includes('等待当前负责人处理'));assert.ok(!html.includes('确认回退并留痕'));assert.ok(!html.includes('完成本环节，交下一步'));});
test('默认摘要显示真实预约日期时间、现场待办与分项科室',()=>{
  const state={stage:'planner',data:{advisor:{text:''},booking:{entries:[{id:'a',title:'开单门诊',hospital:'医院甲',department:'内科',expert:'专家甲',status:'booked',date:'2026-10-01',time:'09:30'},{id:'b',type:'exam',title:'超声',hospital:'医院甲',department:'超声科',mode:'onsite',status:'pending',note:'先开单再预约'}]}}};
  const html=renderToStaticMarkup(React.createElement(handoff(),{state}));
  for(const value of ['2026-10-01','09:30','内科','超声科','专家甲','现场预约（未完成）','先开单再预约'])assert.ok(html.includes(value));
  assert.ok(!html.includes('<details'));
  state.data.execute={onsite:[{id:'b',status:'booked',date:'2026-10-02',time:'10:00'}]};
  const done=renderToStaticMarkup(React.createElement(handoff(),{state}));assert.ok(done.includes('2026-10-02'));assert.ok(!done.includes('现场预约（未完成）'));
});

test('派单阶段允许本次健管补记实际代诊，规划师保留派单权限',()=>{
  const html=render('planner',false,{_id:'healthManager',role:'healthManager'});
  assert.match(html,/提交记录，交规划师核对/);
  assert.doesNotMatch(html,/确认派单，交就医专员|等待当前负责人处理/);
  assert.doesNotMatch(render('planner',false,{_id:'another',role:'healthManager'}),/提交记录，交规划师核对/);
  assert.match(render('planner'),/确认派单，交就医专员/);
});
test('规划师查看存量代诊记录直接看到核实结案，未办事项仍可派单',()=>{
 const patch={assistanceTemplate:{serviceMode:'single',serviceType:'proxy_visit'},visitHandoff:{note:'已代诊并反馈'}};
 const html=render('planner',true,null,patch);
 assert.match(html,/确认办理结果并结案/);assert.doesNotMatch(html,/确认派单，交就医专员/);
 assert.match(render('planner',true,null,{...patch,visitHandoff:null}),/确认派单，交就医专员/);
 assert.doesNotMatch(render('planner',false,{role:'healthManager',_id:'healthManager'},patch),/确认办理结果并结案/);
});

test('结案后按本客户的既有模板入口继续，待办期间不发起下一项',()=>{
 const html=render('closed',true,{role:'healthPlanner',_id:'healthPlanner'},{finalized:true});
 assert.match(html,/href="\/patients\/patient\?tab=membership&amp;medicalLaunch=1"/);
 assert.doesNotMatch(render('planner'),/按模板发起后续就医协助/);
 assert.doesNotMatch(render('closed',true,{role:'healthManager',_id:'healthManager'},{finalized:true}),/medicalLaunch=1/);
});
