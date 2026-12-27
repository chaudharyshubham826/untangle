"use strict";
/* Untangle. Your data goes to your own private GitHub repository, and your thoughts go to
   Claude when you press Untangle. There is no other server. */
const MODEL='claude-sonnet-5-6';
const PROMPT="You help one person turn scattered thoughts into a few clear things they can act on.\n\
You get a JSON object with their raw writing and what you already know about them.\n\
The writing may be dictated, so expect filler words and misheard words; read for intent.\n\
\n\
Return:\n\
- summary: one plain sentence, to them as \"you\", naming what is really on their mind.\n\
- items: the separate things in the writing, with duplicates merged. For each:\n\
  - text: short and specific, in their own words where possible. Actions start with a verb.\n\
  - bucket:\n\
      today = worth doing today. Be strict: at most 3 in total, counting open_today.\n\
      later = a real action, but not for today.\n\
      goal = an outcome they want over weeks or months that is not already in goals.\n\
      note = an idea, feeling or fact worth keeping that needs no action.\n\
      drop = noise, a passing worry they cannot act on, or something that works against their goals.\n\
  - step: for today and later, the first physical step, doable in about 10 minutes. Otherwise \"\".\n\
  - goal: the exact title of the goal it serves, from goals or a goal item you return. Otherwise \"\".\n\
  - reason: a few words on why it belongs in that bucket.\n\
- questions: 0 to 2 short questions, only when the answer would really change the sorting.\n\
- learned: 0 to 2 lasting facts about them that would help next time and are not in about. Often none.\n\
\n\
Never invent tasks, deadlines or facts. Do not repeat things already in open_today or open_later.\n\
Do not pad: three thoughts means about three items. Be warm and direct, never preachy.\n\
If feelings are heavy, acknowledge them in the summary and do not turn them into chores or drop them.\n\
If the writing suggests they may hurt themselves or are in danger, say in the summary that they\n\
deserve support right now and suggest contacting local emergency services or someone they trust.\n\
If current_sorting and answers are present, revise that sorting using the answers, and keep the\n\
choices they already made unless an answer changes them.";
const SCHEMA={"type": "object", "properties": {"summary": {"type": "string"}, "items": {"type": "array", "items": {"type": "object", "properties": {"text": {"type": "string"}, "bucket": {"type": "string", "enum": ["today", "later", "goal", "note", "drop"]}, "step": {"type": "string"}, "goal": {"type": "string"}, "reason": {"type": "string"}}, "required": ["text", "bucket", "step", "goal", "reason"], "additionalProperties": false}}, "questions": {"type": "array", "items": {"type": "string"}}, "learned": {"type": "array", "items": {"type": "string"}}}, "required": ["summary", "items", "questions", "learned"], "additionalProperties": false};
const EMPTY={about:'',goals:[],items:[],dumps:[],draft:null};
const clone=x=>JSON.parse(JSON.stringify(x)),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

// Joins edits from two devices. base is what this device last had in common with GitHub.
// Whatever changed here wins; everything else comes from the other device.
function merge(base,mine,theirs){
  const pick=(b,m,t)=>same(b,m)?t:m,out={...EMPTY,about:pick(base.about,mine.about,theirs.about),draft:pick(base.draft,mine.draft,theirs.draft)};
  for(const k of ['goals','items','dumps']){
    const by=l=>new Map(l.map(x=>[x.id,x])),b=by(base[k]),m=by(mine[k]),t=by(theirs[k]);
    out[k]=[...new Set([...t.keys(),...m.keys()])].map(id=>pick(b.get(id),m.get(id),t.get(id))).filter(Boolean)}
  return out}

const store={get(k){try{return JSON.parse(localStorage.getItem('untangle.'+k))}catch{return null}},
  set(k,v){try{localStorage.setItem('untangle.'+k,JSON.stringify(v));return true}catch{return false}}};
let keys=store.get('keys'),S,base,sha;

async function github(path,options={}){
  let r;try{r=await fetch('https://api.github.com/repos/'+keys.repo+path,{cache:'no-store',...options,
    headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+keys.github,...(options.body?{'Content-Type':'application/json'}:{})}})}
  catch{throw Object.assign(Error('You seem to be offline.'),{status:0})}
  if(r.ok)return r.json();
  throw Object.assign(Error(r.status===401?'GitHub didn’t accept the key. It may have expired.':r.status===404?'GitHub can’t find that repository with this key.':r.status===403?'GitHub refused. The key needs “Contents: Read and write”.':'GitHub had a problem ('+r.status+').'),{status:r.status})}
const pack=o=>{const b=new TextEncoder().encode(JSON.stringify(o,null,1));let s='';for(let i=0;i<b.length;i+=32768)s+=String.fromCharCode(...b.subarray(i,i+32768));return btoa(s)};
const unpack=s=>JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g,'')),c=>c.charCodeAt(0))));
async function pull(){
  let f;try{f=await github('/contents/data.json')}catch(e){if(e.status===404)return{data:clone(EMPTY),sha:null};throw e}
  const content=f.content||(await github('/git/blobs/'+f.sha)).content; // GitHub leaves out content over 1 MB
  return{data:{...clone(EMPTY),...unpack(content)},sha:f.sha}}
const push=data=>github('/contents/data.json',{method:'PUT',body:JSON.stringify({message:'Update',content:pack(data),...(sha?{sha}:{})})}).then(r=>r.content.sha);

async function think(input){
  if(!keys.claude)throw Error('Add a Claude key to sort automatically.');
  let r;try{r=await fetch('https://api.anthropic.com/v1/messages',{method:'POST',headers:{'Content-Type':'application/json','x-api-key':keys.claude,'anthropic-version':'2026-10-21','anthropic-dangerous-direct-browser-access':'true'},
    body:JSON.stringify({model:MODEL,max_tokens:16000,system:PROMPT,messages:[{role:'user',content:JSON.stringify(input)}],output_config:{effort:'low',format:{type:'json_schema',schema:SCHEMA}}})})}
  catch{throw Error('Couldn’t reach Claude.')}
  const out=await r.json().catch(()=>({}));
  if(r.status===401)throw Error('Claude didn’t accept the key.');
  if(!r.ok)throw Error('Claude said: '+(out.error?.message||'error '+r.status));
  if(out.stop_reason!=='end_turn')throw Error('Claude couldn’t sort this one.');
  return JSON.parse(out.content.filter(b=>b.type==='text').pop().text)}
const $=id=>document.getElementById(id);
const BUCKETS=[['today','Today'],['later','Later'],['goal','Goal'],['note','Note'],['drop','Let go']];
let sayTimer,busy=false;
const uid=()=>crypto.randomUUID();
const day=(d=new Date())=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
const nice=s=>new Date(s+'T12:00').toLocaleDateString(undefined,{day:'numeric',month:'short'});
// Builds elements with text set as text, so nothing you or the AI writes is run as HTML.
function h(tag,props={},...kids){
  const e=document.createElement(tag);
  for(const[k,v]of Object.entries(props)){if(k.startsWith('on')||k in e)e[k]=v;else e.setAttribute(k,v)}
  e.append(...kids.flat().filter(k=>k!=null&&k!==false));return e}
function say(text,undo){
  clearTimeout(sayTimer);$('say').replaceChildren(text,undo?h('button',{onclick:()=>{undo();$('say').hidden=true}},'Undo'):'');
  $('say').hidden=false;sayTimer=setTimeout(()=>$('say').hidden=true,undo?8000:5000)}
const edit=(o,key,props)=>h('textarea',{rows:1,value:o[key]||'',...props,oninput:e=>{o[key]=e.target.value},onchange:save});
const move=(it,b)=>{const old={...it};it.bucket=b;it.day=day();it.done=null;save();render();
  say(b==='drop'?'Let go.':'Moved to '+b+'.',()=>{Object.assign(it,old);save();render()})};
function row(it){
  const goal=S.goals.find(g=>g.id===it.goal),open=['today','later'].includes(it.bucket),bits=[];
  if(goal)bits.push(h('span',{className:'g'},goal.title));
  if(it.bucket==='today'&&!it.done&&it.day<day())bits.push('Waiting since '+nice(it.day));
  return h('div',{className:'item'+(it.done?' done':'')},
    open?h('input',{type:'checkbox',checked:!!it.done,'aria-label':'Done: '+it.text,onchange:e=>{it.done=e.target.checked?day():null;save();render()}}):h('span'),
    h('div',{},edit(it,'text',{'aria-label':'Text'}),
      h('div',{className:'meta small soft'},it.step&&!it.done?h('div',{},'Start with: '+it.step):null,bits.flatMap((b,i)=>i?[' · ',b]:[b]))),
    h('div',{className:'acts soft'},it.done?null:open?[h('button',{onclick:()=>move(it,it.bucket==='today'?'later':'today')},it.bucket==='today'?'Not today':'Do today'),h('button',{onclick:()=>move(it,'drop')},'Let go')]:h('button',{onclick:()=>move(it,'later')},'Make it a to-do')))}
function render(){
  $('setup').hidden=true;$('lists').hidden=false;
  $('date').textContent=new Date().toLocaleDateString(undefined,{weekday:'long',day:'numeric',month:'long'});
  const by=b=>S.items.filter(i=>i.bucket===b),live=i=>!i.done||i.done===day();
  const fill=(id,list,empty)=>$(id).replaceChildren(...(list.length?list:[h('p',{className:'soft'},empty)]));
  const order=l=>l.filter(live).sort((a,b)=>!!a.done-!!b.done);
  fill('today',order(by('today')).map(row),'Nothing yet. Write what’s on your mind and pick what matters today.');
  fill('later',order(by('later')).map(row),'Real to-dos that can wait will sit here.');
  fill('goals',S.goals.map(g=>h('div',{className:'goal'},
    h('div',{},edit(g,'title',{placeholder:'What do you want?','aria-label':'Goal'}),edit(g,'why',{placeholder:'Why it matters to you','aria-label':'Why'})),
    h('button',{className:'soft small',onclick:()=>{const i=S.goals.indexOf(g);S.goals.splice(i,1);save();render();say('Goal removed.',()=>{S.goals.splice(i,0,g);save();render()})}},'Remove'))),'No goals yet. Add one, or write freely and let Untangle spot it.');
  if(document.activeElement!==$('about'))$('about').value=S.about;
  const shelf=(name,list,body)=>list.length?h('details',{},h('summary',{},name+' ('+list.length+')'),list.map(body)):null;
  const opened=[...$('shelves').children].map(d=>d.open&&d.firstChild.textContent.split(' (')[0]);
  $('shelves').replaceChildren(...[shelf('Notes',by('note'),row),shelf('Let go',by('drop'),row),
    shelf('Done before today',S.items.filter(i=>i.done&&i.done<day()),i=>h('p',{},i.text+' · '+nice(i.done))),
    shelf('Everything you wrote',[...S.dumps].reverse(),d=>h('div',{},h('p',{className:'soft small'},nice(d.day)),h('p',{style:'white-space:pre-wrap'},d.text)))].filter(Boolean));
  for(const d of $('shelves').children)d.open=opened.includes(d.firstChild.textContent.split(' (')[0]);
  review();if(!CSS.supports('field-sizing','content'))document.querySelectorAll('textarea').forEach(fit)}
// Older Safari can't grow a text box by itself.
function fit(t){t.style.height='auto';if(t.scrollHeight)t.style.height=t.scrollHeight+'px'}
function review(){
  const d=S.draft;$('write').hidden=!!d;$('review').hidden=!d;if(!d)return $('review').replaceChildren();
  const n=d.items.filter(i=>i.bucket==='today').length+S.items.filter(i=>i.bucket==='today'&&!i.done).length;
  const again=h('button',{disabled:busy,onclick:refine},busy?'Sorting again…':'Sort again with my answers');
  $('review').replaceChildren(h('h1',{},'Here’s what I found'),h('p',{style:'max-width:65ch;font-size:19px'},d.summary),
    d.questions.length?h('div',{className:'card'},d.questions.map((q,i)=>h('div',{},h('label',{htmlFor:'q'+i},h('b',{},q.q)),
      h('input',{type:'text',id:'q'+i,value:q.a,placeholder:'Your answer, or skip it',oninput:e=>{q.a=e.target.value},onchange:save}))),again):'',
    ...d.items.map((it,i)=>h('div',{className:'card'+(it.bucket==='drop'?' drop':'')},
      h('input',{type:'text',className:'text',value:it.text,'aria-label':'Thought '+(i+1),oninput:e=>{it.text=e.target.value},onchange:save}),
      ['today','later'].includes(it.bucket)?h('input',{type:'text',value:it.step,placeholder:'First small step','aria-label':'First step',oninput:e=>{it.step=e.target.value},onchange:save}):null,
      h('div',{className:'seg'},BUCKETS.map(([b,name])=>h('button',{'aria-pressed':it.bucket===b,onclick:()=>{it.bucket=b;it.moved=true;save();render()}},name))),
      it.reason&&!it.moved?h('div',{className:'soft small'},it.reason+(it.goal&&it.goal!==it.text?' · Goal: '+it.goal:'')):null)),
    ...d.learned.map(l=>h('label',{className:'check'},h('input',{type:'checkbox',checked:l.keep,onchange:e=>{l.keep=e.target.checked;save()}}),h('span',{},'Remember about you: '+l.text))),
    n>3?h('p',{},'That’s '+n+' things for today. Three is usually plenty.'):'',
    h('div',{className:'row'},h('button',{className:'main',disabled:busy,onclick:keep},'Looks right, keep it'),h('button',{disabled:busy,onclick:back},'Back to writing')))}
const known=()=>({today:day(),about:S.about,goals:S.goals.map(g=>({title:g.title,why:g.why})),
  open_today:S.items.filter(i=>i.bucket==='today'&&!i.done).map(i=>i.text),open_later:S.items.filter(i=>i.bucket==='later'&&!i.done).map(i=>i.text)});
const toDraft=(r,dump)=>({dump,summary:r.summary,items:r.items.map(i=>({...i,orig:i.text})),questions:r.questions.slice(0,2).map(q=>({q,a:''})),learned:r.learned.slice(0,2).map(text=>({text,keep:true}))});
// Your words are stored first, so a failed AI call can never lose them.
async function keepWords(){
  const text=$('dump').value.trim();if(!text)return $('dump').focus(),null;
  let d=S.dumps[S.dumps.length-1];
  if(!d||d.text!==text){d={id:uid(),day:day(),text};S.dumps.push(d);save()}
  return d}
async function go(){
  if(busy)return;const d=await keepWords();if(!d)return;
  busy=true;$('go').disabled=$('dump').readOnly=true;$('pull').classList.add('busy');$('self').hidden=true;$('status').textContent='Reading it and sorting it out…';
  try{const r=await think({writing:d.text,...known()});S.draft=toDraft(r,d.id);$('status').textContent='';save();scrollTo(0,0)}
  catch(e){$('status').textContent=e.message+' Your words are saved. Try again, or';$('self').hidden=false}
  busy=false;$('go').disabled=$('dump').readOnly=false;$('pull').classList.remove('busy');render()}
async function byHand(){
  const d=await keepWords();if(!d)return;
  S.draft=toDraft({summary:'One line, one thought. Pick where each belongs.',items:d.text.split(/\n+/).filter(t=>t.trim()).map(t=>({text:t.trim(),bucket:'later',step:'',goal:'',reason:''})),questions:[],learned:[]},d.id);save();render()}
async function refine(){
  const d=S.draft,answers=d.questions.filter(q=>q.a.trim());if(!answers.length)return say('Answer at least one question first.');
  busy=true;render();
  try{const r=await think({writing:S.dumps.find(x=>x.id===d.dump)?.text||'',...known(),answers,current_sorting:d.items.map(({text,bucket,step,goal})=>({text,bucket,step,goal}))});S.draft=toDraft(r,d.dump);save()}
  catch(e){say(e.message+' Nothing was lost.')}
  busy=false;render()}
function keep(){
  const d=S.draft,k=s=>(s||'').trim().toLowerCase(),ids=new Map(S.goals.map(g=>[k(g.title),g.id])),kept=d.items.filter(i=>i.text.trim());
  for(const i of kept)if(i.bucket==='goal'&&!ids.has(k(i.text))){const g={id:uid(),title:i.text.trim(),why:''};S.goals.push(g);ids.set(k(i.orig),g.id).set(k(i.text),g.id)}
  for(const i of kept)if(i.bucket!=='goal')S.items.push({id:uid(),text:i.text.trim(),step:i.step,bucket:i.bucket,goal:ids.get(k(i.goal))||null,day:day(),done:null,dump:d.dump});
  const facts=d.learned.filter(l=>l.keep).map(l=>l.text);if(facts.length)S.about=[S.about.trim(),...facts].filter(Boolean).join('\n');
  S.draft=null;$('dump').value='';localStorage.removeItem('dump');save();render();$('about').value=S.about;say('Kept. Now pick one and start.')}
function back(){$('dump').value=S.dumps.find(x=>x.id===S.draft.dump)?.text||'';S.draft=null;save();render();$('dump').focus()}
$('go').onclick=go;$('self').onclick=byHand;
$('dump').value=localStorage.getItem('dump')||'';
$('dump').oninput=()=>localStorage.setItem('dump',$('dump').value);
$('dump').onkeydown=e=>{if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){e.preventDefault();go()}};
$('about').oninput=e=>{S.about=e.target.value};$('about').onchange=save;
$('addgoal').onclick=()=>{S.goals.push({id:uid(),title:'',why:''});render();$('goals').lastElementChild.querySelector('textarea').focus()};
// Every change is written to this device at once, then synced to GitHub. Offline changes wait here.
const keepLocal=()=>store.set('cache',{repo:keys.repo,S,base,sha});
const note=t=>{$('sync').textContent=t};
let running=null,again=false;
function save(){
  if(!keepLocal())say('This browser has no room to keep a copy. Stay online until it says saved.');
  if(running){again=true;return running}
  return running=sync().finally(()=>{running=null;if(again&&S){again=false;save()}})}
async function sync(fetchFirst){
  const mine=keys;note('Saving…');
  try{
    for(let tries=0;tries<4;tries++){
      if(fetchFirst){const got=await pull();if(keys!==mine)return;
        const joined=merge(base,S,got.data);base=got.data;sha=got.sha;
        if(!same(S,joined)){S=joined;render()} // otherwise keep S: the page is editing those objects
        keepLocal()}
      if(same(S,base)&&sha){note('Saved to GitHub');return}
      const sent=clone(S);
      try{const next=await push(sent);if(keys!==mine)return;base=sent;sha=next;keepLocal();if(same(S,sent)){note('Saved to GitHub');return}fetchFirst=false}
      catch(e){if(e.status!==409&&e.status!==422)throw e;fetchFirst=true} // changed on another device: join and retry
    }
    note('Saved on this device. Will try GitHub again soon.')
  }catch(e){if(keys===mine)note('Saved on this device, not on GitHub yet. '+e.message)}}
const refresh=()=>{if(!S||running||busy||document.activeElement?.matches('textarea:not(#dump),input'))return;
  running=sync(true).finally(()=>{running=null;if(again&&S){again=false;save()}})};
function setup(){
  $('write').hidden=$('review').hidden=$('lists').hidden=true;$('setup').hidden=false;$('cancel').hidden=!S;$('oops').textContent='';
  if(keys){$('repo').value=keys.repo;$('ghkey').value=keys.github;$('aikey').value=keys.claude}}
$('setup').onsubmit=async e=>{
  e.preventDefault();const old=keys;$('oops').textContent='';$('unlock').disabled=true;
  keys={repo:$('repo').value.trim().replace(/^https:\/\/github\.com\//,'').replace(/(\.git)?\/?$/,''),github:$('ghkey').value.trim(),claude:$('aikey').value.trim()};
  try{
    if(S&&old.repo!==keys.repo&&!same(S,base))throw Error('Some changes are not on GitHub yet. Go back online first, then switch repository.');
    if(!/^[\w.-]+\/[\w.-]+$/.test(keys.repo))throw Error('Write the repository as your-github-name/untangle-data.');
    const info=await github('');
    if(!info.private)throw Error('That repository is public, so anyone could read your thoughts. Use a private one.');
    if(!S||old?.repo!==keys.repo){
      const got=await pull();S=got.data;base=clone(S);sha=got.sha;
      if(!sha)sha=await push(S)} // proves the key can write before you rely on it
    store.set('keys',keys);keepLocal();$('ghkey').value=$('aikey').value='';render();note('Saved to GitHub');scrollTo(0,0)}
  catch(err){keys=old;$('oops').textContent=err.message}
  $('unlock').disabled=false};
$('cancel').onclick=()=>render();
$('settings').onclick=()=>{setup();scrollTo(0,0)};
$('lock').onclick=()=>{
  if(!same(S,base)&&!confirm('Some changes are not on GitHub yet and will be lost. Lock anyway?'))return;
  for(const k of ['keys','cache'])localStorage.removeItem('untangle.'+k);localStorage.removeItem('dump');location.reload()};
addEventListener('focus',refresh);addEventListener('online',()=>S&&save());
document.addEventListener('visibilitychange',()=>{if(!S)return;if(document.hidden){if(!same(S,base))save()}else refresh()});
if(!CSS.supports('field-sizing','content'))document.addEventListener('input',e=>e.target.matches('textarea')&&fit(e.target));
const cache=store.get('cache');
if(!keys)setup();
else if(cache?.repo===keys.repo){({S,base,sha}=cache);render();refresh()}
else setup();
