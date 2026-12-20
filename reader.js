/* DOMiNANCE reader experience: continuous by default; optional focused modes. */
(() => {
'use strict';
const main=document.getElementById('main');
if(!main)return;
const allowed=['continuous','section','presentation'];
const safe=(key,fallback,values)=>{try{const x=localStorage.getItem(key);return values.includes(x)?x:fallback}catch{return fallback}};
let mode=safe('dom-reader-mode','continuous',allowed);
let scale=Number(safe('dom-reader-scale','100',['90','100','110','120']));
let width=safe('dom-reader-width','comfortable',['comfortable','wide']);
let currentSlug='',sections=[],activeSection=0,article=null,rendering=false;
const save=(key,value)=>{try{localStorage.setItem(key,String(value))}catch{}};
function findSlug(){return(location.hash.split('?')[0].split('/')[3]||'')}
function setClasses(){
 document.documentElement.dataset.readerScale=String(scale);
 document.documentElement.dataset.readerWidth=width;
 document.documentElement.dataset.readerMode=mode;
}
function getSections(){
 const root=article.querySelector('.article-text');
 if(!root)return[];
 const children=[...root.children], groups=[];
 let current=null;
 for(const node of children){
   const deepSection=node.classList.contains('deep-section');
   if(node.tagName==='H2'||deepSection){
     const heading=deepSection?node.querySelector('h2'):node;
     current={heading,nodes:[node],name:(heading||node).textContent.trim(),deep:deepSection};
     groups.push(current);
   }else if(current){current.nodes.push(node)}
   else if(node.tagName==='H1'){current=null}   // the chapter's own title is hidden; it is not a card
   else{
     if(!groups.length)groups.push({heading:null,nodes:[],name:'Introduction'});
     groups[0].nodes.push(node)
   }
 }
 // Deep Dive sections are hidden in Core Breakdown, so they are not sections or cards there.
 return document.documentElement.dataset.depth==='core'?groups.filter(g=>!g.deep):groups;
}
function showSection(index){
 if(!sections.length)return;
 activeSection=Math.max(0,Math.min(index,sections.length-1));
 sections.forEach((s,i)=>s.nodes.forEach(n=>{n.hidden=mode!=='continuous'&&i!==activeSection}));
 const tracker=main.querySelector('#reader-position');
 if(tracker)tracker.textContent=`${mode==='presentation'?'Card':'Section'} ${activeSection+1} of ${sections.length}`;
 const previous=main.querySelector('#reader-prev'),next=main.querySelector('#reader-next');
 if(previous)previous.disabled=activeSection===0;
 if(next)next.disabled=activeSection===sections.length-1;
 const picker=main.querySelector('#sections-select');
 if(picker&&sections[activeSection].heading?.id)picker.value=sections[activeSection].heading.id;
 save('dom-last-section-'+currentSlug,activeSection);
 if(sections[activeSection].heading?.id)save('dom-reader-anchor-'+currentSlug,sections[activeSection].heading.id);
}
function selectMode(newMode){
 mode=newMode;save('dom-reader-mode',mode);setClasses();
 main.querySelectorAll('[data-reader-mode]').forEach(button=>{const chosen=button.dataset.readerMode===mode;button.setAttribute('aria-pressed',String(chosen));});
 const nav=main.querySelector('#reader-section-nav');
 if(article) article.setAttribute('aria-label',mode==='presentation'?'Focused presentation reading':'Chapter reading');
 if(nav)nav.hidden=mode==='continuous';
 if(mode==='continuous'){
   sections.forEach(s=>s.nodes.forEach(n=>{n.hidden=false}));
 }else showSection(activeSection);
}
function go(index){
 showSection(index);
 article.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});
 article.querySelector('#reader-position')?.setAttribute('tabindex','-1');
}
// Preserve the paragraph under the reader’s eye as text reflows or a mode hides other sections.
function withPlace(change){
 const line=innerHeight*.32;
 const visible=sections.flatMap((section,index)=>section.nodes.map(node=>({node,index})))
   .filter(({node})=>node.getClientRects().length);
 const at=visible.find(({node})=>node.getBoundingClientRect().bottom>line);
 if(!at || at.node.getBoundingClientRect().top>line+60){change();return}
 const {node,index}=at;
 const anchor=[...node.querySelectorAll('p,li')].find(n=>n.getBoundingClientRect().bottom>line)||node;
 const y=anchor.getBoundingClientRect().top;
 activeSection=index;
 change();
 if(anchor.getClientRects().length)window.scrollBy({top:anchor.getBoundingClientRect().top-y,behavior:'instant'});
}
function mount(){
 if(rendering)return;
 const next=main.querySelector('.article-sheet:not(.is-skeleton)');
 if(next!==article)document.querySelector('.top-actions .reader-toggle')?.remove();
 if(!next){article=null;currentSlug='';document.documentElement.classList.remove('reading-focus');return}
 const slug=findSlug();
 if(next===article&&slug===currentSlug)return;
 rendering=true;
 article=next;currentSlug=slug;
 const toggle=document.createElement('button');
 toggle.type='button';
 toggle.className='small-icon reader-toggle';
 toggle.textContent='Aa';
 toggle.title='Reading options';
 toggle.setAttribute('aria-label','Reading options');
 toggle.setAttribute('aria-haspopup','dialog');
 toggle.setAttribute('aria-controls','reader-panel');
 toggle.setAttribute('aria-expanded','false');
 document.querySelector('.top-actions').prepend(toggle);
 const toolbar=document.createElement('dialog');
 toolbar.id='reader-panel';
 toolbar.setAttribute('aria-labelledby','reader-title');
 toolbar.innerHTML=`<div class="reader-head"><strong id="reader-title">Reading options</strong><button class="reader-done" type="button">Done</button></div>
 <div class="reader-label">Reading mode</div><div class="reader-modes" role="group" aria-label="Reading mode"><button type="button" data-reader-mode="continuous">Continuous</button><button type="button" data-reader-mode="section">Sections</button><button type="button" data-reader-mode="presentation">Cards</button></div>
 <div class="reader-label">Text size</div>
 <div id="reader-size" class="reader-choices" role="group" aria-label="Text size"></div>
 <div class="reader-label width-label">Line width</div>
 <div id="reader-width" class="reader-choices" role="group" aria-label="Line width"></div>
 <button type="button" class="reader-focus" role="switch" aria-checked="false">Focus mode<span aria-hidden="true"></span></button>`;
 article.append(toolbar);
 const depth=article.querySelector('.depth-switch');
 if(depth){
   const choices=depth.cloneNode(true);
   choices.className='reader-depth';
   toolbar.append(choices);
 }
 toggle.addEventListener('click',()=>{
   toolbar.showModal();
   toggle.setAttribute('aria-expanded','true');
 });
 toolbar.addEventListener('close',()=>toggle.setAttribute('aria-expanded','false'));
 toolbar.querySelector('.reader-done').onclick=()=>toolbar.close();
 toolbar.addEventListener('click',e=>{
   if(e.target!==toolbar)return;
   const r=toolbar.getBoundingClientRect();
   if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)toolbar.close();
 });
 toolbar.addEventListener('keydown',e=>e.stopPropagation());
 const nav=document.createElement('nav');nav.id='reader-section-nav';nav.className='reader-section-nav';
 nav.setAttribute('aria-label','Section reading navigation');
 nav.innerHTML='<button type="button" id="reader-prev">← Previous</button><span id="reader-position" aria-live="polite"></span><button type="button" id="reader-next">Next →</button>';
 article.querySelector('.article-text')?.after(nav);
 sections=getSections();
 const savedId=safe('dom-reader-anchor-'+slug,'',sections.map(s=>s.heading?.id));
 const saved=Number(safe('dom-last-section-'+slug,'0',Array.from({length:sections.length},(_,i)=>String(i))));
  activeSection=savedId?sections.findIndex(s=>s.heading?.id===savedId):saved;
 toolbar.querySelectorAll('[data-reader-mode]').forEach(button=>button.addEventListener('click',()=>withPlace(()=>selectMode(button.dataset.readerMode))));
 function choice(id,items,value,update){
   const group=toolbar.querySelector('#reader-'+id);
   for(const [key,label] of items){
     const b=document.createElement('button');
     b.type='button';b.value=key;b.textContent=label;
     b.setAttribute('aria-pressed',String(key===value));
     b.onclick=()=>withPlace(()=>{
       update(key);setClasses();
       for(const item of group.children)item.setAttribute('aria-pressed',String(item===b));
     });
     group.append(b);
   }
 }
 choice('size',[[90,'Small'],[100,'Normal'],[110,'Large'],[120,'Extra large']],scale,v=>{scale=v;save('dom-reader-scale',v)});
 choice('width',[['comfortable','Comfortable'],['wide','Wide']],width,v=>{width=v;save('dom-reader-width',v)});
 const focus=toolbar.querySelector('.reader-focus');
 focus.setAttribute('aria-checked',String(document.documentElement.classList.contains('reading-focus')));
 focus.onclick=()=>withPlace(()=>{
   focus.setAttribute('aria-checked',String(document.documentElement.classList.toggle('reading-focus')));
 });
 const info=article.querySelector('.article-summary');
 if(depth && info)toolbar.append(info);
 nav.querySelector('#reader-prev').addEventListener('click',()=>go(activeSection-1));
 nav.querySelector('#reader-next').addEventListener('click',()=>go(activeSection+1));
 article.addEventListener('keydown',event=>{
   if(mode!=='presentation'||event.altKey||event.ctrlKey||event.metaKey||/^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(event.target.tagName))return;
   if(event.key==='ArrowRight'||event.key==='PageDown'){event.preventDefault();if(activeSection<sections.length-1)go(activeSection+1)}
   if(event.key==='ArrowLeft'||event.key==='PageUp'){event.preventDefault();if(activeSection>0)go(activeSection-1)}
 });
 // Cards mode on touch screens: swipe left/right to move between cards (not inside interactives or tables).
 let sx=0,sy=0,st=0;
 article.addEventListener('touchstart',e=>{if(mode!=='presentation'||e.touches.length!==1)return;const t=e.touches[0];sx=t.clientX;sy=t.clientY;st=Date.now()},{passive:true});
 article.addEventListener('touchend',e=>{
   if(mode!=='presentation'||!st)return;
   const t=e.changedTouches[0],dx=t.clientX-sx,dy=t.clientY-sy;st=0;
   if(e.target.closest('.teaching-widget,table,input,select,button,.view-switch,pre'))return;
   if(Math.abs(dx)>70&&Math.abs(dx)>2*Math.abs(dy)){if(dx<0&&activeSection<sections.length-1)go(activeSection+1);else if(dx>0&&activeSection>0)go(activeSection-1)}
 },{passive:true});
 main.querySelector('#sections-select')?.addEventListener('change',event=>{
   if(mode==='continuous')return;
   const index=sections.findIndex(s=>s.heading?.id===event.target.value);
   if(index>=0)go(index);
 });
 main.querySelectorAll('[data-scroll]').forEach(link=>link.addEventListener('click',()=>{
   if(mode==='continuous')return;
   const index=sections.findIndex(s=>s.heading?.id===link.dataset.scroll);
   if(index>=0)showSection(index);
 },true));
 selectMode(mode);setClasses();
 rendering=false;
}
window.addEventListener('dom:section',event=>{
 if(!article||mode==='continuous')return;
 const target=document.getElementById(event.detail);
 const index=sections.findIndex(s=>s.nodes.some(n=>n===target||n.contains(target)));
 if(index>=0)showSection(index);
});
window.addEventListener('dom:depth',()=>{
 if(!article||!article.isConnected)return;
 const id=sections[activeSection]?.heading?.id;
 sections.forEach(s=>s.nodes.forEach(n=>{n.hidden=false}));
 sections=getSections();
 const index=sections.findIndex(s=>s.heading?.id===id);
 activeSection=index>=0?index:Math.min(activeSection,sections.length-1);
 if(mode!=='continuous')showSection(activeSection);
});
setClasses();
const observer=new MutationObserver(()=>{if(!rendering)mount()});
observer.observe(main,{childList:true});
mount();
})();