/* Shared by every page: language switch, header, menu, Facebook links, projects data, photo viewer.
   A page registers what to re-render on a language change with SITE.onLang(fn). */
(()=>{
/* Facebook page: put the full URL here and the links appear in the menu, contact and footer */
const FB='https://www.facebook.com/shiragolanmaor';
let lang=window.__lang==='en'?'en':'he';const en=()=>lang==='en';
const hooks=[];

/* fallback when the database can't be reached; the live list comes from Supabase */
const STATIC=[
 {t:"בית פרטי ברמת בית שמש",m:"שכונת מ3, תכנון ועיצוב מלא",te:"Private house in Ramat Beit Shemesh",me:"M3 neighborhood, full planning and design",img:["m3-dining","m3-living","m3-kitchen","m3-brass","m3-bedroom","m3-sofa"],a:"סלון ופינת אוכל בבית פרטי",ae:"Living and dining room in a private house"},
 {t:"שדרוג דירת קבלן",m:"גבעת זאב",te:"New-build apartment upgrade",me:"Givat Ze'ev",img:["gz-kitchen","gz-living"],a:"מטבח שחור עם אי לבן ומנורות כדוריות",ae:"Black kitchen with a white island and globe pendants"},
 {t:"דירת נופש",m:"ירושלים",te:"Holiday apartment",me:"Jerusalem",img:["jlm-dining","jlm-living"],a:"פינת אוכל עם קיר טקסטורה ונברשת עגולה",ae:"Dining area with a textured wall and a round chandelier"},
 {t:"פנטהאוז מעוצב",m:"בית שמש",te:"Designed penthouse",me:"Beit Shemesh",img:["bs-penthouse"],a:"סלון עם חיפוי קיר מפוספס וספות אפורות",ae:"Living room with a ribbed wall and grey sofas"},
 {t:"תכנון מטבח",m:"ירושלים",te:"Kitchen design",me:"Jerusalem",img:["jlm-kitchen"],a:"מטבח עם תאורה תלויה דקה וחזיתות עץ",ae:"Kitchen with slim pendant lights and wood fronts"},
 {t:"דירה בבניין בוטיק",m:"רחביה, הדמיה בשלב תכנון",te:"Apartment in a boutique building",me:"Rehavia, rendering at planning stage",img:["rehavia"],a:"הדמיית מטבח עם שיש ועץ",ae:"Kitchen rendering with marble and wood"}
].map((p,i)=>({...p,id:String(i)}));

/* English falls back to Hebrew when a project has no English yet */
const tt=p=>(en()&&p.te)||p.t||'',mm=p=>(en()&&p.te)?(p.me||''):(p.m||''),alt=p=>(en()?(p.ae||p.te):p.a)||tt(p);
const src=n=>/[/.]/.test(n)?n:`${n}.jpg`;
/* lighter copy (1200px) for cards and the project page; the full photo stays for the full-screen viewer.
   Photos added later have no copy yet: the <img> falls back to the original (see the error listener below). */
const BKT='/storage/v1/object/public/photos/';
const sm=n=>{const u=src(n);return u.includes(BKT)&&!u.includes(BKT+'w/')?u.replace(BKT,BKT+'w/'):u};
document.addEventListener('error',e=>{const im=e.target;if(im.tagName==='IMG'&&im.src.includes(BKT+'w/')&&!im.dataset.fb){im.dataset.fb=1;im.src=im.src.replace(BKT+'w/',BKT)}},true);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let cache=null;
function projects(){
  if(cache)return cache;
  cache=(async()=>{const C=window.SITE_CFG;if(!C||!C.url||!C.key)return STATIC;
    try{const r=await fetch(`${C.url}/rest/v1/projects?select=*&hidden=eq.false&order=sort.asc`,{headers:{apikey:C.key,Authorization:'Bearer '+C.key}});
      if(!r.ok)return STATIC;const rows=await r.json();if(!Array.isArray(rows)||!rows.length)return STATIC;
      return rows.map(x=>({id:x.id,t:x.title,m:x.place,te:x.title_en||'',me:x.place_en||'',img:Array.isArray(x.images)?x.images:[]})).filter(p=>p.img.length);
    }catch(e){return STATIC}})();
  return cache;
}
const purl=p=>`project.html?id=${encodeURIComponent(p.id)}`;

if(FB){document.querySelectorAll('.fb').forEach(a=>{a.href=FB;a.hidden=false});document.querySelectorAll('.fbli').forEach(li=>li.hidden=false)}

/* photo viewer: SITE.view(project, startIndex) */
const dv=document.getElementById('dv');let vio=null;
const fwd=()=>en()?1:-1;
function view(p,start=0){if(!dv)return;
  const strip=document.getElementById('strip'),vc=document.getElementById('vc');
  document.getElementById('vt').textContent=tt(p);
  strip.innerHTML=p.img.map((n,k)=>`<img src="${esc(src(n))}" alt="${esc(alt(p))}, ${en()?'photo':'תמונה'} ${k+1}" data-k="${k}" decoding="async">`).join('');
  vc.textContent=p.img.length>1?`${start+1} / ${p.img.length}`:'';
  const vis=new Set();if(vio)vio.disconnect();
  vio=new IntersectionObserver(es=>{es.forEach(e=>{const k=+e.target.dataset.k;e.isIntersecting?vis.add(k):vis.delete(k)});if(vis.size&&p.img.length>1)vc.textContent=`${Math.min(...vis)+1} / ${p.img.length}`},{root:strip,threshold:.6});
  strip.querySelectorAll('img').forEach(im=>vio.observe(im));
  if(!dv.open)dv.showModal();
  const t=strip.children[start];requestAnimationFrame(()=>{if(t)t.scrollIntoView({block:'nearest',inline:'center'});strip.focus()});
}
if(dv){const strip=document.getElementById('strip');
  const go=d=>strip.scrollBy({left:d*strip.clientWidth*0.8*fwd(),behavior:'smooth'});
  document.getElementById('vx').onclick=()=>dv.close();
  document.getElementById('vnx').onclick=()=>go(1);
  document.getElementById('vp').onclick=()=>go(-1);
  dv.addEventListener('keydown',e=>{if(e.key==='ArrowLeft')go(-fwd());if(e.key==='ArrowRight')go(fwd())});
  dv.addEventListener('click',e=>{if(e.target===dv)dv.close()});
}

/* language switch: swaps every [data-en] text / alt / aria-label, then the page re-renders its dynamic parts */
const DESC=document.querySelector('meta[name=description]');
const META={he:{title:document.title,desc:DESC?DESC.content:''},en:{title:document.body.dataset.enTitle||document.title,desc:document.body.dataset.enDesc||''}};
const swap=(sel,get,set,key)=>document.querySelectorAll(sel).forEach(el=>{if(el.dataset[key]===undefined)el.dataset[key]=get(el);set(el,en()?el.getAttribute('data-en'+(key==='he'?'':'-'+key.slice(2).toLowerCase())):el.dataset[key])});
const langLabels=()=>document.querySelectorAll('.lang').forEach(b=>{b.textContent=en()?'עב':'EN';b.lang=en()?'he':'en';b.setAttribute('aria-label',en()?'עב, עברית':'EN, English')});
function applyLang(){
  const h=document.documentElement;h.lang=lang;h.dir=en()?'ltr':'rtl';
  swap('[data-en]',el=>el.textContent,(el,v)=>el.textContent=v,'he');
  swap('[data-en-alt]',el=>el.getAttribute('alt'),(el,v)=>el.setAttribute('alt',v),'heAlt');
  swap('[data-en-label]',el=>el.getAttribute('aria-label'),(el,v)=>el.setAttribute('aria-label',v),'heLabel');
  document.querySelectorAll('.fw').forEach(el=>el.textContent=en()?'→':'←');
  document.querySelectorAll('.bk').forEach(el=>el.textContent=en()?'←':'→');
  langLabels();
  if(!document.body.dataset.dynTitle)document.title=META[lang].title;
  if(DESC&&META[lang].desc)DESC.content=META[lang].desc;
  hooks.forEach(f=>f());
}
function setLang(l){lang=l;try{localStorage.setItem('lang',l)}catch(e){}
  const u=new URL(location.href);if(en())u.searchParams.set('lang','en');else u.searchParams.delete('lang');history.replaceState(null,'',u);applyLang()}
document.querySelectorAll('.lang').forEach(b=>b.onclick=()=>setLang(en()?'he':'en'));

/* header: solid on inner pages, and on the home page after the first screen of the film */
const hdr=document.getElementById('hdr'),overFilm=!!document.getElementById('vhero');
const onS=()=>hdr.classList.toggle('s',!overFilm||scrollY>innerHeight*.7);
addEventListener('scroll',onS,{passive:true});onS();

/* menu */
const mn=document.getElementById('menu'),mo=document.getElementById('mOpen');
const setM=o=>{mn.classList.toggle('open',o);mo.setAttribute('aria-expanded',o);document.body.style.overflow=o?'hidden':'';if(o)document.getElementById('mClose').focus();else mo.focus()};
mo.onclick=()=>setM(true);document.getElementById('mClose').onclick=()=>setM(false);
mn.querySelectorAll('.mnav a,.brand').forEach(a=>a.addEventListener('click',()=>setM(false)));
addEventListener('keydown',e=>{if(!mn.classList.contains('open'))return;if(e.key==='Escape')setM(false);
  /* keep Tab inside the open menu */
  if(e.key==='Tab'){const f=[...mn.querySelectorAll('a[href],button')].filter(x=>!x.hidden&&x.offsetParent),a=f[0],z=f[f.length-1];
    if(e.shiftKey&&document.activeElement===a){e.preventDefault();z.focus()}else if(!e.shiftKey&&document.activeElement===z){e.preventDefault();a.focus()}}});
/* mark the current page in the menu */
const here=location.pathname.split('/').pop()||'index.html';
mn.querySelectorAll('.mnav a').forEach(a=>{if(a.getAttribute('href')===here)a.setAttribute('aria-current','page')});

window.SITE={en,tt,mm,alt,src,sm,esc,projects,purl,view,onLang:f=>hooks.push(f),
  calm:matchMedia('(prefers-reduced-motion:reduce)').matches,
  start(){if(en())applyLang();else langLabels()}};
})();
