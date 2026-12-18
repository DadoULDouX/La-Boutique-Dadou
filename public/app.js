const $=(s,r=document)=>r.querySelector(s), $$=(s,r=document)=>[...r.querySelectorAll(s)];
const state={categories:[],items:[],listings:[],watch:[],top:null,view:'dashboard',topSort:'opportunity'};
const months=['Janvier','Février','Mars','Avril','Mai','Juin','Juillet','Août','Septembre','Octobre','Novembre','Décembre'];
const platformColors={Vinted:'#5f8d79',Leboncoin:'#b56d3b',eBay:'#746c92',Autre:'#9a9a91'};
const statusLabels={en_vente:'En stock',listed:'En annonce',reserve:'Réservé',vente_en_cours:'Vente en cours',vente_finalisee:'Vente finalisée',retire:'Retiré'};
function displayStatus(item){
  if(Number(item.pending_quantity)>0)return 'vente_en_cours';
  if(item.listing_id||(item.legacy_published&&item.status==='en_vente'))return 'listed';
  return item.status==='vendu'?'vente_finalisee':item.status;
}
const canSellItem=i=>!i.listing_id&&['en_vente','reserve'].includes(i.status)&&!Number(i.pending_quantity)&&Number(i.available_quantity)>0;
const canListItem=i=>i.inventory_mode==='single'&&displayStatus(i)==='en_vente'&&!i.sale_id&&Number(i.available_quantity)>0;
const today=()=>new Date().toISOString().slice(0,10);
const euro=n=>new Intl.NumberFormat('fr-FR',{style:'currency',currency:'EUR'}).format(Number(n||0));
const percent=new Intl.NumberFormat('fr-FR',{style:'percent',maximumFractionDigits:1});
const escapeHtml=s=>String(s??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
const fmtDate=s=>s?new Date(s+'T12:00:00').toLocaleDateString('fr-FR'):'—';

async function api(path,options={}){
  const res=await fetch(path,{headers:{'Content-Type':'application/json',...(options.headers||{})},...options});
  if(res.status===401){showAuth(false);throw new Error('Votre session a expiré.');}
  const content=res.headers.get('content-type')||'';
  const data=content.includes('json')?await res.json():await res.blob();
  if(!res.ok)throw new Error(data.error||'Une erreur est survenue.');
  return data;
}
function toast(message,error=false){const el=document.createElement('div');el.className='toast'+(error?' error':'');el.textContent=message;$('#toast-zone').append(el);setTimeout(()=>el.remove(),3800)}
function openModal(html){
  $('#modal-content').innerHTML=html;
  $('#modal').classList.remove('hidden');
  document.body.classList.add('modal-open');
}
function closeModal(){
  stopBarcodeScan();
  // Safari iOS conserve parfois le zoom appliqué à un champ encore actif.
  // Retirer le focus avant de masquer la modale rend immédiatement le
  // tableau de bord à sa largeur normale.
  if($('#modal').contains(document.activeElement))document.activeElement.blur();
  $('#modal').classList.add('hidden');
  $('#modal-content').innerHTML='';
  document.body.classList.remove('modal-open');
}
document.addEventListener('click',e=>{if(e.target.matches('[data-close]'))closeModal();});

async function boot(){
  const auth=await api('/api/auth/state');
  if(!auth.configured)return showAuth(true);
  if(!auth.authenticated)return showAuth(false);
  await enterApp();
}
function showAuth(setup){
  $('#app').classList.add('hidden');$('#auth').classList.remove('hidden');
  $('#auth-title').textContent=setup?'Créer votre espace privé':'Bienvenue';
  $('#auth-copy').textContent=setup?'Choisissez un mot de passe d’au moins 8 caractères. Un code de récupération vous sera remis.':'Saisissez votre mot de passe pour accéder à votre boutique.';
  $('#auth-form').dataset.mode=setup?'setup':'login';
  $('#recover-toggle').classList.toggle('hidden',setup);
}
$('#auth-form').addEventListener('submit',async e=>{
  e.preventDefault();const mode=e.currentTarget.dataset.mode;
  try{const result=await api('/api/auth/'+mode,{method:'POST',body:JSON.stringify({password:$('#auth-password').value})});
    if(result.recovery)showRecovery(result.recovery);else await enterApp();
  }catch(err){toast(err.message,true)}
});
$('#recover-toggle').addEventListener('click',()=>$('#recover-form').classList.toggle('hidden'));
$('#recover-form').addEventListener('submit',async e=>{e.preventDefault();try{const r=await api('/api/auth/recover',{method:'POST',body:JSON.stringify({recovery:$('#recovery-code').value,password:$('#recovery-password').value})});showRecovery(r.recovery)}catch(err){toast(err.message,true)}});
function showRecovery(code){openModal(`<p class="eyebrow accent">À CONSERVER</p><h2>Votre code de récupération</h2><p class="muted">Notez ce code dans un endroit sûr. Il permet de créer un nouveau mot de passe sans e-mail.</p><div style="font:800 24px Manrope;letter-spacing:.08em;text-align:center;padding:22px;background:#f0ece4;border-radius:12px;margin:22px 0">${code}</div><button id="recovery-done" class="btn primary wide">J’ai conservé ce code</button>`);$('#recovery-done').onclick=async()=>{closeModal();await enterApp()}}
async function enterApp(){
  $('#auth').classList.add('hidden');$('#app').classList.remove('hidden');
  state.categories=await api('/api/categories');fillCategorySelects();
  const year=new Date().getFullYear();$('#dash-year').innerHTML=[-2,-1,0,1].map(o=>`<option ${o===0?'selected':''}>${year+o}</option>`).join('');
  $('#dash-month').innerHTML=months.map((m,i)=>`<option value="${i+1}" ${i===new Date().getMonth()?'selected':''}>${m}</option>`).join('');
  const start=new Date(year,0,1);$('#accounting-start').value=start.toISOString().slice(0,10);$('#accounting-end').value=today();
  await Promise.all([loadDashboard(),loadItems(),loadWatch()]);
}
function fillCategorySelects(){const opts=state.categories.map(c=>`<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');$('#items-category').innerHTML='<option value="">Toutes les catégories</option>'+opts}

$$('#nav button[data-view]').forEach(b=>b.addEventListener('click',()=>navigate(b.dataset.view)));
$$('[data-go]').forEach(b=>b.addEventListener('click',()=>navigate(b.dataset.go)));
async function navigate(view){
  state.view=view;$$('.view').forEach(v=>v.classList.remove('active'));$(`#${view}-view`).classList.add('active');
  $$('#nav button').forEach(b=>b.classList.toggle('active',b.dataset.view===view));$('.sidebar').classList.remove('open');
  const headings={dashboard:['TABLEAU DE BORD','Bonjour Dadou 👋'],items:['INVENTAIRE','Stock unitaire'],'to-list':['INVENTAIRE','À mettre en vente'],listings:['ANNONCES','En vente'],top:['ANALYSE','Top ventes'],watch:['SOURCING','À rechercher'],accounting:['LIVRE DE COMPTE','Comptabilité'],telegram:['AUTOMATISATION','Telegram'],projections:['SIMULATION','Projections']};
  $('#page-heading').innerHTML=`<p class="eyebrow">${headings[view][0]}</p><h1>${headings[view][1]}</h1>`;
  if(view==='dashboard')await loadDashboard();if(view==='items')await loadItems();if(view==='listings')await loadListings();if(view==='top')await loadTop();if(view==='watch')await loadWatch();if(view==='accounting')await loadAccounting();if(view==='telegram')await loadTelegram();
  if(view==='to-list')await loadToList();
}
$('#mobile-menu').onclick=()=>$('.sidebar').classList.toggle('open');
$('#lock-btn').onclick=async()=>{try{await api('/api/auth/logout',{method:'POST',body:'{}'})}finally{location.reload()}};
$('#backup-btn').onclick=()=>{location.href='/api/backup';toast('Sauvegarde préparée.')};

async function loadDashboard(){
  const y=$('#dash-year').value||new Date().getFullYear(),m=$('#dash-month').value||new Date().getMonth()+1;
  const d=await api(`/api/dashboard?year=${y}&month=${m}`);renderDashboard(d);
}
$('#dash-year').onchange=loadDashboard;$('#dash-month').onchange=loadDashboard;
function renderDashboard(d){
  const cards=[['Argent dépensé',d.year.spent,'↙','#f4e9de','#a86236',`${d.year.purchased_count} achat${d.year.purchased_count>1?'s':''}`],['Argent encaissé',d.year.revenue,'↗','#e4eee8','#486b5b',`${d.year.sold_count} vente${d.year.sold_count>1?'s':''}`],['Marge réalisée',d.year.margin,'＋','#eee9f3','#746c92',`Moyenne ${euro(d.year.average_margin)}`],['Valeur du stock',d.stock.cost,'◇','#e7edf1','#5e7890',`${d.stock.count} article${d.stock.count>1?'s':''} disponible${d.stock.count>1?'s':''}`]];
  $('#year-kpis').innerHTML=cards.map(c=>`<div class="kpi" style="--tint:${c[3]};--tone:${c[4]}"><div class="kpi-top"><span>${c[0]} · ${d.selected_year}</span><i class="kpi-icon">${c[2]}</i></div><strong>${euro(c[1])}</strong><small>${c[5]}</small></div>`).join('');
  const max=Math.max(1,...d.monthly.flatMap(x=>[x.spent,x.revenue,Math.max(0,x.margin)]));
  $('#bar-chart').innerHTML=d.monthly.map((x,i)=>`<div class="bar-month" title="${months[i]} — achats ${euro(x.spent)}, ventes ${euro(x.revenue)}, marge ${euro(x.margin)}"><span class="p" style="height:${x.spent/max*100}%"></span><span class="r" style="height:${x.revenue/max*100}%"></span><span class="m" style="height:${Math.max(0,x.margin)/max*100}%"></span><label>${months[i].slice(0,3)}</label></div>`).join('');
  renderDonut(d.platforms);
  $('#month-title').textContent=`${months[d.selected_month-1]} ${d.selected_year}`;
  $('#month-kpis').innerHTML=[['Dépensé',d.month.spent],['Encaissé',d.month.revenue],['Marge',d.month.margin],['Articles vendus',d.month.sold_count]].map((x,i)=>`<div class="mini-kpi"><span>${x[0]}</span><strong>${i===3?x[1]:euro(x[1])}</strong></div>`).join('');
  $('#recent-list').innerHTML=d.recent.length?d.recent.map(r=>`<div class="recent-row"><span class="recent-icon">${r.kind==='vente'?'✓':r.kind==='vente_en_cours'?'…':'↙'}</span><div><strong>${escapeHtml(r.label)}</strong><small>${fmtDate(r.occurred_on)}</small></div><b class="${r.kind==='vente'?'margin-positive':''}">${r.kind==='vente'?'+':r.kind==='achat'?'−':'≈'}${euro(r.amount)}</b></div>`).join(''):'<div class="empty">Vos premières opérations apparaîtront ici.</div>';
  $('#nav-stock').textContent=d.stock.count;
}
function renderDonut(rows){
  const total=rows.reduce((s,r)=>s+r.count,0);let at=0;const gradients=[];
  rows.forEach(r=>{const from=total?at/total*360:0;at+=r.count;const to=total?at/total*360:0;gradients.push(`${platformColors[r.platform]} ${from}deg ${to}deg`)});
  const bg=gradients.length?`conic-gradient(${gradients.join(',')})`:'#ebe7df';
  $('#donut-wrap').innerHTML=`<div class="donut" style="background:${bg}"><div class="donut-center"><strong>${total}</strong><small>ventes</small></div></div><div class="platform-legend">${rows.length?rows.map(r=>`<div class="platform-row"><span style="background:${platformColors[r.platform]}"></span><span>${r.platform}</span><b>${Math.round(r.count/total*100)}%</b></div>`).join(''):'<p class="muted">Aucune vente cette année.</p>'}</div>`;
}

async function loadItems(){
  const p=new URLSearchParams({search:$('#items-search').value,status:$('#items-status').value,category:$('#items-category').value});
  state.items=await api('/api/items?'+p);renderItems();
}
let itemSearchTimer;$('#items-search').oninput=()=>{clearTimeout(itemSearchTimer);itemSearchTimer=setTimeout(loadItems,220)};$('#items-status').onchange=loadItems;$('#items-category').onchange=loadItems;

let toListSearchTimer;
let toListLoad=0;
async function loadToList(){
  const load=++toListLoad;
  const search=$('#to-list-search').value.trim();
  const root=$('#to-list-items');
  try{
    const items=await api('/api/items?'+new URLSearchParams({status:'to_list',search}));
    if(load!==toListLoad)return;
    root.innerHTML=items.length?renderInventoryTable(items,true,true):
      `<div class="card empty">${search?'Aucun article ne correspond à la recherche.':'Aucun nouvel article à mettre en vente.'}</div>`;
    bindInventoryActions(root);
    const itemsById=new Map(items.map(item=>[String(item.id),item]));
    $$('[data-mark-listed]',root).forEach(button=>button.onclick=()=>{
      const item=itemsById.get(button.dataset.markListed);
      renderListingForm([item],item);
    });
  }catch(error){if(load===toListLoad)toast(error.message,true);}
}
$('#to-list-search').oninput=()=>{
  clearTimeout(toListSearchTimer);
  toListSearchTimer=setTimeout(loadToList,220);
};
$('#global-search').addEventListener('keydown',async e=>{if(e.key==='Enter'){await navigate('items');$('#items-search').value=e.target.value;await loadItems();if(state.items.length===1)showItem(state.items[0].id)}});
document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();$('#global-search').focus()}if(e.key==='Escape')closeModal()});

let activeScan;
let barcodeReader;

function stopBarcodeScan(){
  const scan=activeScan;
  activeScan=null;
  scan?.controls?.stop();
  scan?.stream?.getTracks().forEach(track=>track.stop());
}

function loadBarcodeReader(){
  if(!barcodeReader){
    barcodeReader=new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src='/vendor/zxing-browser.min.js';
      script.onload=()=>resolve(window.ZXingBrowser.BrowserMultiFormatOneDReader);
      script.onerror=()=>{script.remove();reject(new Error('Lecteur indisponible.'));};
      document.head.append(script);
    }).catch(error=>{barcodeReader=null;throw error;});
  }
  return barcodeReader;
}

async function findBarcode(code,scan){
  if(activeScan!==scan||scan.searching)return;
  scan.searching=true;
  scan.cameraCancelled=true;
  scan.controls?.stop();
  scan.stream?.getTracks().forEach(track=>track.stop());
  $('#barcode-preview').classList.add('hidden');
  $('#barcode-feedback').textContent='Recherche dans l’inventaire…';
  try{
    const items=await api('/api/items?'+new URLSearchParams({barcode:code}));
    if(activeScan!==scan)return;
    if(items.length===1){
      closeModal();
      await showItem(items[0].id);
      return;
    }
    if(!items.length){
      $('#barcode-feedback').textContent='Aucun article trouvé pour ce code-barres.';
      $('#barcode-value').value=code;
      return;
    }
    stopBarcodeScan();
    openModal(`<h2>Articles correspondants</h2><p class="muted">Code-barres ${escapeHtml(code)}</p>
      <div class="barcode-results">${items.map(item=>`<button type="button" class="btn secondary" data-barcode-item="${item.id}">
        <strong>${escapeHtml(item.designation)}</strong>
        <small>${escapeHtml(item.code)} · ${escapeHtml(statusLabels[displayStatus(item)]||item.status)}${item.serial_number?' · Série '+escapeHtml(item.serial_number):''}</small>
      </button>`).join('')}</div>`);
    $$('[data-barcode-item]').forEach(button=>button.onclick=()=>showItem(button.dataset.barcodeItem));
  }catch(error){
    const feedback=$('#barcode-feedback');
    if(feedback)feedback.textContent=error.message;
    else toast(error.message,true);
  }finally{
    scan.searching=false;
  }
}

async function openBarcodeScan(){
  stopBarcodeScan();
  openModal(`<h2>Scanner un code-barres</h2>
    <video id="barcode-preview" class="barcode-preview hidden" playsinline muted></video>
    <p id="barcode-feedback" class="muted" role="status">Autorise la caméra et place le code-barres dans le cadre.</p>
    <form id="barcode-form" class="stack-form">
      <label>Code-barres<input id="barcode-value" autocomplete="off" maxlength="64" required></label>
      <div class="modal-action-row"><button type="submit" class="btn primary">Rechercher</button>
      <button id="barcode-restart" type="button" class="btn secondary">Relancer la caméra</button></div>
    </form>`);
  const scan={searching:false};
  activeScan=scan;
  $('#barcode-form').onsubmit=event=>{
    event.preventDefault();
    const code=$('#barcode-value').value.trim();
    if(code)findBarcode(code,scan);
  };
  $('#barcode-restart').onclick=openBarcodeScan;
  const preview=$('#barcode-preview');
  try{
    if(!navigator.mediaDevices?.getUserMedia)throw new Error('Caméra indisponible.');
    const [Reader,stream]=await Promise.all([
      loadBarcodeReader(),
      navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280}},audio:false})
        .then(stream=>{
          if(activeScan!==scan||scan.searching||scan.cameraCancelled)stream.getTracks().forEach(track=>track.stop());
          else scan.stream=stream;
          return stream;
        })
    ]);
    if(activeScan!==scan||scan.searching||!scan.stream)return;
    preview.classList.remove('hidden');
    const controls=await new Reader().decodeFromStream(stream,preview,(result,error,controls)=>{
      if(result&&activeScan===scan&&!scan.searching){
        scan.controls=controls;
        findBarcode(result.getText(),scan);
      }
    });
    if(activeScan!==scan||scan.searching||scan.cameraCancelled)controls.stop();
    else scan.controls=controls;
  }catch(error){
    scan.cameraCancelled=true;
    scan.stream?.getTracks().forEach(track=>track.stop());
    if(activeScan===scan&&!scan.searching){
      preview.classList.add('hidden');
      $('#barcode-feedback').textContent='Caméra indisponible. Tu peux saisir le code à la main.';
    }
  }
}

$('#items-scan').onclick=openBarcodeScan;

function renderItems(){
  const groups=[
    {key:'stock',title:'Articles en stock',copy:'Retrouve aussi les articles déjà associés à une annonce.',items:state.items.filter(i=>
      ['en_vente','listed','reserve','retire'].includes(displayStatus(i))
      || (displayStatus(i)==='vente_en_cours'&&i.inventory_mode==='quantity'&&Number(i.available_quantity)>0)
    )},
    {key:'done',title:'Ventes finalisées',copy:'Historique des ventes intégrées à vos résultats.',items:state.items.filter(i=>displayStatus(i)==='vente_finalisee')}
  ];
  const root=$('#items-groups');
  root.innerHTML=groups.map(group=>`<section class="inventory-group ${group.key}">
    <div class="inventory-group-head"><div><h3>${group.title}</h3><p>${group.copy}</p></div><span>${group.items.length}</span></div>
    ${renderInventoryTable(group.items,group.key==='stock')}
  </section>`).join('');
  $('#items-empty').classList.toggle('hidden',groups.some(group=>group.items.length>0));
  $('#items-empty').innerHTML='<strong>Aucun article trouvé</strong><p>Ajoutez votre premier article ou modifiez les filtres.</p>';
  bindInventoryActions(root);
}

function itemPriceEstimate(item){
  const quantity=item.inventory_mode==='quantity';
  const count=Number(item.listing_item_count);
  const inLot=count>1&&item.listing_price!=null;
  let price=null;
  if(item.listing_price!=null&&count>0){
    const cents=Math.round(Number(item.listing_price)*100);
    price=(Math.floor(cents/count)+(Number(item.listing_item_index)<cents%count?1:0))/100;
  }else if(Number(item.list_price)>0){
    price=Number(item.list_price);
  }
  const costCents=Math.round(Number(item.purchase_price)*100)/(quantity?Number(item.initial_quantity):1);
  const difference=price===null?null:Math.round(price*100)-costCents;
  const margin=difference===null?null:(Math.sign(difference)*Math.round(Math.abs(difference))||0)/100;
  return {price,margin,inLot,quantity,rate:difference!==null&&costCents>0?difference/costCents:null};
}

function estimateMarginClass(margin){
  if(margin>0)return 'margin-positive';
  return margin<0?'margin-negative':'';
}

function renderInventoryTable(items,stock=false,toList=false){
  const row=item=>{
    const status=displayStatus(item);
    const st=stock&&status==='vente_en_cours'?'en_vente':status;
    const estimate=itemPriceEstimate(item);
    return `<tr>
      <td><div class="item-main">
        <span class="item-icon">${escapeHtml(item.designation.slice(0,1).toUpperCase())}</span>
        <div><strong>${escapeHtml(item.designation)}</strong><small>${escapeHtml(item.code)}${item.serial_number?' · '+escapeHtml(item.serial_number):''}${estimate.quantity?` · ${item.available_quantity} disponible(s) sur ${item.initial_quantity}`:''}</small></div>
      </div></td>
      <td>${escapeHtml(item.category_name||'—')}</td>
      <td>${euro(item.purchase_price)}<br><small class="muted">${estimate.quantity?`${euro(item.unit_cost)} / unité · `:''}${fmtDate(item.purchase_date)}</small></td>
      <td>${estimate.price===null?'<span class="muted">Non renseigné</span>':euro(estimate.price)}
        ${estimate.inLot?'<br><small class="muted">Part du lot</small>':estimate.quantity&&estimate.price!==null?'<br><small class="muted">Par unité</small>':''}</td>
      <td>${estimate.margin===null?'—':`<span class="${estimateMarginClass(estimate.margin)}">${euro(estimate.margin)}</span>${estimate.rate===null?'':`<br><small class="muted">${percent.format(estimate.rate)}${estimate.quantity?' / unité':''}</small>`}`}</td>
      <td><span class="status ${st}">${statusLabels[st]}</span></td>
      <td>${st==='vente_finalisee'?`<span class="margin-positive">+${euro(item.margin)}</span><br><small class="muted">${escapeHtml(item.platform)}${estimate.quantity?` · ${item.sale_quantity} unité(s)`:''}</small>`:'—'}</td>
      <td><div class="table-actions">${toList?`<button class="tiny-btn sell" data-mark-listed="${item.id}">Marquer en vente</button>`:canSellItem(item)?`<button class="tiny-btn sell" data-sell="${item.id}">Vendre</button>`:''}<button class="tiny-btn" data-detail="${item.id}">Voir</button></div></td>
    </tr>`;
  };
  return `<div class="card table-card"><div class="table-scroll"><table>
    <thead><tr><th>Article</th><th>Catégorie</th><th>Achat</th><th>Prix affiché</th><th>Marge espérée</th><th>Statut</th><th>Résultat</th><th></th></tr></thead>
    <tbody>${items.length?items.map(row).join(''):'<tr><td colspan="8" class="group-empty">Aucun élément dans cette section.</td></tr>'}</tbody>
  </table></div></div>`;
}

function bindInventoryActions(root){
  $$('[data-detail]',root).forEach(button=>button.onclick=()=>showItem(Number(button.dataset.detail)));
  $$('[data-sell]',root).forEach(button=>button.onclick=()=>showSell(Number(button.dataset.sell)));
  $$('[data-finalize]',root).forEach(button=>button.onclick=()=>finalizeSale(Number(button.dataset.finalize),button));
}
$$('[data-add],#quick-add').forEach(b=>b.onclick=showAddChoice);
function categoryOptions(selected=''){return state.categories.map(c=>`<option value="${c.id}" ${String(c.id)===String(selected)?'selected':''}>${escapeHtml(c.name)}</option>`).join('')}
function showAddChoice(){
  openModal(`<p class="eyebrow accent">NOUVELLE ENTRÉE</p><h2>Que souhaitez-vous ajouter ?</h2><p class="muted">Choisissez le fonctionnement adapté à votre achat.</p><div class="entry-choices"><button class="entry-choice" id="choice-single"><strong>Article unique</strong><span>Une fiche pour un article du stock.</span></button><button class="entry-choice" id="choice-batch"><strong>Achat d’un lot d’articles</strong><span>Plusieurs fiches créées d’un coup, avec le prix global réparti automatiquement.</span></button><button class="entry-choice" id="choice-quantity"><strong>Stock en quantité</strong><span>Un seul produit vendu progressivement, par exemple un lot de journaux.</span></button></div>`);
  $('#choice-single').onclick=()=>showItemForm();$('#choice-batch').onclick=showBatchForm;$('#choice-quantity').onclick=()=>showItemForm(null,'quantity');
}
function attachCategoryCreator(formSelector){
  $('#new-category').onclick=async()=>{const name=prompt('Nom de la nouvelle catégorie :');if(!name?.trim())return;try{const created=await api('/api/categories',{method:'POST',body:JSON.stringify({name:name.trim()})});state.categories=await api('/api/categories');fillCategorySelects();const select=$(`${formSelector} select[name="category_id"]`);select.innerHTML='<option value="">Sélectionner…</option>'+categoryOptions(created.id);select.value=created.id;toast('Catégorie ajoutée.')}catch(err){toast(err.message,true)}};
}
function showItemForm(item=null,mode='single'){
  mode=item?.inventory_mode||mode;const quantified=mode==='quantity';
  openModal(`<p class="eyebrow accent">${item?'MODIFIER':'NOUVEL ARTICLE'}</p><h2>${item?'Mettre à jour la fiche':quantified?'Ajouter un stock en quantité':'Ajouter un article au stock'}</h2><p class="muted">Les champs marqués d’un astérisque sont obligatoires.</p><form id="item-form" class="form-grid">
  <input type="hidden" name="inventory_mode" value="${mode}">
  <label class="span-2">Désignation *<input name="designation" value="${escapeHtml(item?.designation||'')}" required placeholder="Ex. Nintendo Switch OLED blanche"></label>
  <label class="span-2">Catégorie *<select name="category_id" required><option value="">Sélectionner…</option>${categoryOptions(item?.category_id)}</select><button id="new-category" class="text-btn" type="button">＋ Nouvelle catégorie</button></label>
  ${quantified?`<label>Quantité initiale *<input name="initial_quantity" type="number" min="1" step="1" value="${item?.initial_quantity??''}" ${item?'readonly':''} required></label>`:'<input type="hidden" name="initial_quantity" value="1">'}
  <label>${quantified?'Prix d’achat global':'Prix d’achat'} *<input name="purchase_price" type="number" min="0" step="0.01" value="${item?.purchase_price??''}" required></label>
  <label>${quantified?'Prix indicatif unitaire':'Prix indicatif'}<input name="list_price" type="number" min="0" step="0.01" value="${item?.list_price??''}"></label>
  <label>Date d’achat *<input name="purchase_date" type="date" value="${item?.purchase_date||today()}" required></label>
  ${item?`<label>Date de mise en ligne<input name="listed_date" type="date" value="${item.listed_date||''}"></label>`:''}
  <label class="span-2">N° de série<input name="serial_number" value="${escapeHtml(item?.serial_number||'')}" placeholder="Il restera retrouvable depuis la recherche globale"></label>
  <label class="span-2">Code-barres<input name="barcode" value="${escapeHtml(item?.barcode||'')}" maxlength="64" autocomplete="off"></label>
  <label class="span-2">Observations<textarea name="notes" placeholder="État, accessoires, provenance, informations utiles…">${escapeHtml(item?.notes||'')}</textarea></label>
  <div class="form-actions"><button type="button" class="btn secondary" data-close>Annuler</button><button class="btn primary" type="submit">${item?'Enregistrer':'Ajouter au stock'}</button></div></form>`);
  attachCategoryCreator('#item-form');
  $('#item-form').onsubmit=async e=>{e.preventDefault();const payload=Object.fromEntries(new FormData(e.target));try{await api('/api/items'+(item?'/'+item.id:''),{method:'POST',body:JSON.stringify(payload)});closeModal();toast(item?'Article mis à jour.':'Article ajouté au stock.');await refreshInventoryViews()}catch(err){toast(err.message,true)}};
}
function showBatchForm(){
  openModal(`<p class="eyebrow accent">LOT D’ARTICLES DISTINCTS</p><h2>Créer plusieurs articles</h2><p class="muted">Le prix global sera réparti au centime près. Chaque article peut avoir sa propre catégorie.</p><form id="batch-form" class="form-grid"><label class="span-2">Nom du lot<input name="name" placeholder="Ex. Lot brocante du dimanche"></label><label>Prix d’achat global *<input name="total_price" type="number" min="0" step="0.01" required></label><label>Date d’achat *<input name="purchase_date" type="date" value="${today()}" required></label><label>Date de mise en ligne *<input name="listed_date" type="date" value="${today()}" required></label><div class="span-2"><div class="batch-head"><span class="eyebrow">ARTICLES DU LOT</span><div><button type="button" id="new-batch-category" class="text-btn">＋ Nouvelle catégorie</button><button type="button" id="add-batch-row" class="text-btn">＋ Ajouter une ligne</button></div></div><div id="batch-rows"></div></div><div class="form-actions"><button type="button" class="btn secondary" data-close>Annuler</button><button class="btn primary">Créer toutes les fiches</button></div></form>`);
  const addRow=()=>{const row=document.createElement('div');row.className='batch-row';row.innerHTML=`<input data-field="designation" required placeholder="Désignation de l’article"><select data-field="category_id" required><option value="">Catégorie…</option>${categoryOptions()}</select><input data-field="list_price" type="number" min="0" step="0.01" placeholder="Prix affiché"><input data-field="serial_number" placeholder="N° de série"><button type="button" class="tiny-btn danger">×</button>`;row.querySelector('button').onclick=()=>{if($$('.batch-row').length>1)row.remove()};$('#batch-rows').append(row)};
  addRow();addRow();$('#add-batch-row').onclick=addRow;
  $('#new-batch-category').onclick=async()=>{const name=prompt('Nom de la nouvelle catégorie :');if(!name?.trim())return;try{const created=await api('/api/categories',{method:'POST',body:JSON.stringify({name:name.trim()})});state.categories=await api('/api/categories');fillCategorySelects();$$('.batch-row select[data-field="category_id"]').forEach(select=>{const value=select.value;select.innerHTML='<option value="">Catégorie…</option>'+categoryOptions();select.value=value});toast(`Catégorie « ${created.name} » ajoutée.`)}catch(err){toast(err.message,true)}};
  $('#batch-form').onsubmit=async e=>{e.preventDefault();const fd=new FormData(e.target),payload=Object.fromEntries(fd);payload.items=$$('.batch-row').map(row=>Object.fromEntries([...row.querySelectorAll('[data-field]')].map(input=>[input.dataset.field,input.value])));try{const result=await api('/api/batches',{method:'POST',body:JSON.stringify(payload)});closeModal();toast(`${result.item_count} fiches créées, prix du lot réparti.`);await Promise.all([loadItems(),loadDashboard()])}catch(err){toast(err.message,true)}};
}
async function showItem(id){
  const i=await api('/api/items/'+id);
  const sales=i.inventory_mode==='quantity'?await api(`/api/items/${id}/sales`):[];
  const st=displayStatus(i);
  const quant=i.inventory_mode==='quantity',canSell=canSellItem(i);
  const estimate=itemPriceEstimate(i);
  const history=quant?`<div class="sale-history"><h3>Ventes enregistrées</h3>${sales.filter(s=>!s.cancelled_at).length?sales.filter(s=>!s.cancelled_at).map(s=>`<div class="sale-history-row"><div><strong>${s.quantity} unité(s) · ${escapeHtml(s.platform)}</strong><small>${fmtDate(s.sale_date)} · ${s.finalized_at?'Finalisée':'En cours'}</small></div><div><strong>${euro(s.sale_price)}</strong><small class="${s.finalized_at?'margin-positive':''}">Marge ${euro(s.margin)}</small></div></div>`).join(''):'<p class="muted">Aucune vente enregistrée.</p>'}</div>`:'';
  openModal(`<p class="eyebrow accent">${i.code}</p><h2>${escapeHtml(i.designation)}</h2><p><span class="status ${st}">${statusLabels[st]}</span></p><div class="detail-grid"><div class="detail"><small>${quant?'Achat global':'Prix d’achat'}</small><strong>${euro(i.purchase_price)}</strong>${quant?`<small>${euro(i.unit_cost)} / unité</small>`:''}</div><div class="detail"><small>Prix affiché</small><strong>${estimate.price===null?'Non renseigné':euro(estimate.price)}</strong>${estimate.inLot?`<small>Part estimée du lot · ${euro(i.listing_price)} au total</small>`:estimate.quantity&&estimate.price!==null?'<small>Par unité</small>':''}</div><div class="detail"><small>${quant?'Marge espérée par unité':'Marge espérée'}</small><strong class="${estimateMarginClass(estimate.margin)}">${estimate.margin===null?'—':euro(estimate.margin)}</strong><small>${estimate.price===null?'Renseigner un prix pour calculer la marge':estimate.rate===null?'Taux non calculable avec un coût d’achat nul':`${percent.format(estimate.rate)} sur le coût d’achat`}</small></div>${quant?`<div class="detail"><small>Stock disponible</small><strong>${i.available_quantity} / ${i.initial_quantity}</strong></div><div class="detail"><small>Déjà vendu</small><strong>${i.sold_quantity} unité(s)</strong></div>`:''}<div class="detail"><small>Mise en ligne</small><strong>${fmtDate(i.listing_date||(i.legacy_published?i.listed_date:null))}</strong></div><div class="detail"><small>N° de série</small><strong>${escapeHtml(i.serial_number||'Non renseigné')}</strong></div><div class="detail"><small>Code-barres</small><strong>${escapeHtml(i.barcode||'Non renseigné')}</strong></div>${i.sale_id?`<div class="detail"><small>${st==='vente_en_cours'?'Vente en cours':'Dernière vente'} sur ${i.platform}</small><strong>${euro(i.sale_price)}</strong></div><div class="detail"><small>${st==='vente_finalisee'?'Marge réalisée':'Marge prévue'}</small><strong class="${st==='vente_finalisee'?'margin-positive':''}">${euro(i.margin)}</strong></div>`:''}</div>${i.notes?`<p class="muted item-notes">${escapeHtml(i.notes)}</p>`:''}${history}<div class="modal-action-row"><button id="edit-item" class="btn secondary">Modifier</button>${canListItem(i)?`<button id="mark-item-listed" class="btn primary">Marquer en vente</button>`:''}${canSell?`<button id="sell-item" class="btn primary">${quant?'Enregistrer une vente partielle':'Passer en vente en cours'}</button>`:''}${st==='vente_en_cours'&&!i.listing_id?`<button id="finalize-item" class="btn primary">✓ Vente finalisée</button>`:''}${!quant&&!i.listing_id&&i.status==='en_vente'?`<button id="reserve-item" class="btn secondary">Réserver</button>`:''}${!quant&&!i.listing_id&&i.status==='reserve'?`<button id="unreserve-item" class="btn secondary">Remettre en vente</button>`:''}${!quant&&!i.listing_id&&['en_vente','reserve'].includes(i.status)?`<button id="retire-item" class="btn secondary">Retirer de la vente</button>`:''}${!quant&&!i.listing_id&&i.status==='retire'?`<button id="unretire-item" class="btn secondary">Remettre en vente</button>`:''}${st==='vente_finalisee'?`<button id="watch-item" class="btn secondary">◎ À rechercher</button>`:''}${st==='vente_en_cours'&&!i.listing_id?`<button id="cancel-sale" class="btn danger">Annuler la vente en cours</button>`:''}${i.listing_id?`<button id="open-item-listing" class="btn primary">Voir l’annonce</button>`:''}${!i.listing_id&&!i.sale_listing_id?`<button id="archive-item" class="btn danger">Archiver</button>`:''}</div>`);
  $('#edit-item').onclick=()=>showItemForm(i);if($('#sell-item'))$('#sell-item').onclick=()=>showSell(i.id,i);if($('#finalize-item'))$('#finalize-item').onclick=()=>finalizeSale(i.id);if($('#reserve-item'))$('#reserve-item').onclick=()=>setStatus(i.id,'reserve');if($('#unreserve-item'))$('#unreserve-item').onclick=()=>setStatus(i.id,'en_vente');if($('#retire-item'))$('#retire-item').onclick=()=>setStatus(i.id,'retire');if($('#unretire-item'))$('#unretire-item').onclick=()=>setStatus(i.id,'en_vente');if($('#watch-item'))$('#watch-item').onclick=()=>showWatchForm(i);if($('#cancel-sale'))$('#cancel-sale').onclick=()=>cancelSale(i.id);if($('#archive-item'))$('#archive-item').onclick=()=>archiveItem(i.id);
  if($('#open-item-listing'))$('#open-item-listing').onclick=async()=>{closeModal();await navigate('listings');showListing(i.listing_id)};
  if($('#mark-item-listed'))$('#mark-item-listed').onclick=()=>renderListingForm([i],i);
}
function showSell(id,i=state.items.find(x=>x.id===id)){const quant=i?.inventory_mode==='quantity';openModal(`<p class="eyebrow accent">VENTE EN COURS</p><h2>${escapeHtml(i?.designation||'Article')}</h2><p class="muted">Cette vente ne sera comptabilisée qu’après sa finalisation.${quant?` Stock actuellement disponible : ${i.available_quantity} unité(s).`:''}</p><form id="sell-form" class="form-grid">${quant?`<label>Quantité vendue *<input name="quantity" type="number" min="1" max="${i.available_quantity}" step="1" value="1" required></label>`:'<input type="hidden" name="quantity" value="1">'}<label>${quant?'Prix total de cette vente':'Prix réellement vendu'} *<input name="sale_price" type="number" min="0" step="0.01" value="${i?.list_price||''}" required></label><label>Plateforme *<select name="platform" required><option value="">Sélectionner…</option><option>Vinted</option><option>Leboncoin</option><option>eBay</option><option>Autre</option></select></label><label>Date de vente *<input name="sale_date" type="date" value="${today()}" required></label><label>Référence de transaction<input name="transaction_ref" placeholder="Facultatif"></label><div class="form-actions"><button type="button" class="btn secondary" data-close>Annuler</button><button class="btn primary">Confirmer la vente en cours</button></div></form>`);$('#sell-form').onsubmit=async e=>{e.preventDefault();try{await api(`/api/items/${id}/sell`,{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.target)))});closeModal();toast('La vente est maintenant en cours.');await refreshInventoryViews()}catch(err){toast(err.message,true)}}}
async function finalizeSale(id,button){
  await updateIndividualSale(id,'finalize-sale','Vente finalisée et intégrée aux résultats.',button);
}
async function setStatus(id,status){try{await api(`/api/items/${id}/status`,{method:'POST',body:JSON.stringify({status})});closeModal();await loadItems();toast('Statut mis à jour.')}catch(err){toast(err.message,true)}}
async function cancelSale(id){
  if(!confirm('Annuler cette vente et remettre l’article en vente ?'))return;
  await updateIndividualSale(id,'cancel-sale','Vente annulée.');
}
async function updateIndividualSale(id,action,message,button){
  if(button)button.disabled=true;
  try{
    await api(`/api/items/${id}/${action}`,{method:'POST',body:'{}'});
    closeModal();
    toast(message);
    await refreshInventoryViews();
  }catch(err){
    toast(err.message,true);
  }finally{
    if(button)button.disabled=false;
  }
}
async function refreshInventoryViews(){
  const views=[loadItems(),loadDashboard()];
  if(state.view==='listings')views.push(loadListings());
  if(state.view==='to-list')views.push(loadToList());
  await Promise.all(views);
}
async function archiveItem(id){if(!confirm('Archiver cet article ? Il ne figurera plus dans vos résultats.'))return;try{await api(`/api/items/${id}`,{method:'DELETE'});closeModal();await refreshInventoryViews();toast('Article archivé.')}catch(err){toast(err.message,true)}}

async function loadListings(){
  const root=$('#listings-groups');
  try{
    const [listings,pendingItems,publishedItems]=await Promise.all([
      api('/api/sale-listings'),
      api('/api/items?status=vente_en_cours'),
      api('/api/items?status=legacy_published')
    ]);
    state.listings=listings;
    const directSales=pendingItems.filter(item=>!item.listing_id);
    const groups=[
      ['pending','Ventes en cours','Aucune vente en cours.'],
      ['active','Annonces en ligne','Aucune annonce en ligne.'],
      ['sold','Ventes finalisées','Aucune annonce vendue.']
    ];
    root.innerHTML=groups.map(([status,title,empty])=>{
      const entries=listings.filter(listing=>listing.status===status&&!listing.sale_group_id);
      const grouped=new Map();
      listings.filter(listing=>listing.status===status&&listing.sale_group_id).forEach(listing=>{
        const members=grouped.get(listing.sale_group_id)||[];
        members.push(listing);
        grouped.set(listing.sale_group_id,members);
      });
      const individual=status==='pending'?directSales:[];
      const published=status==='active'?publishedItems:[];
      const count=entries.length+grouped.size+individual.length+published.length;
      return `<section class="inventory-group ${status}">
        <div class="inventory-group-head"><h3>${title}</h3><span>${count}</span></div>
        ${count?`<div class="card listing-list">${[...grouped].map(([id,members])=>`
          <div class="listing-row">
            <div><strong>Vente groupée · ${members.length} annonces</strong><small>${escapeHtml(members[0].sale_group_title)} · ${escapeHtml(members[0].sale_platform)}</small></div>
            <b>${euro(groupSaleTotal(members))}</b>
            <button type="button" class="tiny-btn" data-sale-group="${id}">Voir</button>
          </div>`).join('')}${entries.map(listing=>`
          <div class="listing-row">
            <div><strong>${escapeHtml(listing.title)}</strong><small>${listing.items.length===1?'1 article':`Lot de ${listing.items.length} articles`}${listing.sale_platform?' · '+escapeHtml(listing.sale_platform):''} · ${fmtDate(listing.listed_date)}</small></div>
            <b>${euro(listing.sale_price??listing.list_price)}</b>
            <span class="table-actions">
              ${status==='active'?`<button type="button" class="tiny-btn sell" data-sell-listing="${listing.id}">Vendre</button>`:''}
              <button type="button" class="tiny-btn" data-listing="${listing.id}">Voir</button>
            </span>
          </div>`).join('')}${individual.map(item=>`
          <div class="listing-row pending-sale-row">
            <div><strong>${escapeHtml(item.designation)}</strong><small>${escapeHtml(item.code)} · ${escapeHtml(item.platform)}${item.inventory_mode==='quantity'?` · ${item.sale_quantity} unité(s)`:''}</small></div>
            <b>${euro(item.sale_price)}</b>
            <span class="table-actions">
              <button type="button" class="tiny-btn sell" data-finalize="${item.id}">Finaliser</button>
              <button type="button" class="tiny-btn" data-detail="${item.id}">Voir</button>
            </span>
          </div>`).join('')}${published.map(item=>`
          <div class="listing-row pending-sale-row">
            <div><strong>${escapeHtml(item.designation)}</strong><small>${escapeHtml(item.code)} · ${fmtDate(item.listed_date)}${item.inventory_mode==='quantity'?` · ${item.available_quantity} disponible(s)`:''}</small></div>
            <b>${Number(item.list_price)>0?euro(item.list_price)+(item.inventory_mode==='quantity'?' / unité':''):'Prix non renseigné'}</b>
            <span class="table-actions">
              <button type="button" class="tiny-btn sell" data-published-sell="${item.id}">Vendre</button>
              <button type="button" class="tiny-btn" data-published-detail="${item.id}">Voir</button>
            </span>
          </div>`).join('')}</div>`:`<div class="card listing-list"><p class="group-empty">${empty}</p></div>`}
        </section>`;
    }).join('');
    $$('[data-listing]').forEach(button=>button.onclick=()=>showListing(Number(button.dataset.listing)));
    $$('[data-sell-listing]',root).forEach(button=>button.onclick=()=>{
      const listing=state.listings.find(entry=>entry.id===Number(button.dataset.sellListing));
      if(listing?.status==='active')showListingSale(listing);
    });
    $$('[data-sale-group]',root).forEach(button=>button.onclick=()=>showSaleGroup(Number(button.dataset.saleGroup)));
    bindInventoryActions(root);
    const publishedById=new Map(publishedItems.map(item=>[String(item.id),item]));
    $$('[data-published-sell]',root).forEach(button=>button.onclick=()=>{
      const item=publishedById.get(button.dataset.publishedSell);
      showSell(item.id,item);
    });
    $$('[data-published-detail]',root).forEach(button=>button.onclick=()=>showPublishedItem(publishedById.get(button.dataset.publishedDetail)));
  }catch(err){
    state.listings=[];
    $('#listings-groups').textContent=err.message;
  }
}

function showPublishedItem(item){
  openModal(`<h2>${escapeHtml(item.designation)}</h2>
    <p class="muted">${escapeHtml(item.code)} · Mise en ligne le ${fmtDate(item.listed_date)}</p>
    <div class="modal-action-row">
      <button type="button" class="btn primary" id="sell-published-item">Enregistrer la vente</button>
      <button type="button" class="btn secondary" id="view-published-item">Voir la fiche</button>
      <button type="button" class="btn secondary" id="withdraw-published-item">Retirer l’annonce</button>
    </div>`);
  $('#sell-published-item').onclick=()=>showSell(item.id,item);
  $('#view-published-item').onclick=()=>showItem(item.id);
  $('#withdraw-published-item').onclick=async e=>{
    if(confirm('Retirer cette annonce de ton suivi ?')){
      await updateIndividualSale(item.id,'withdraw-publication','Annonce retirée.',e.currentTarget);
    }
  };
}

$('#simulate-offer').onclick=()=>showOfferForm();
$('#group-sale').onclick=()=>showOfferForm(true);

async function showOfferForm(recording=false){
  try{
    const [listings,publishedItems]=await Promise.all([
      api('/api/sale-listings'),
      recording?[]:api('/api/items?status=legacy_published')
    ]);
    if(state.view!=='listings')return;
    const offers=[
      ...listings.filter(listing=>listing.status==='active').map(listing=>({
        listing, title:listing.title, count:listing.items.length, cost:listing.purchase_cost,
        references:listing.items.map(item=>item.code+' '+item.designation).join(' ')
      })),
      ...publishedItems.filter(item=>item.inventory_mode==='single').map(item=>({
        title:item.designation, count:1, cost:item.purchase_price, references:item.code
      }))
    ].sort((a,b)=>a.title.localeCompare(b.title,'fr'));
    if(recording&&offers.length<2){
      toast('Il faut au moins deux annonces en ligne pour enregistrer une vente groupée.');
      return;
    }
    if(!offers.length){
      toast('Aucune annonce d’articles unitaires à sélectionner.');
      return;
    }

    openModal(`<h2>${recording?'Enregistrer une vente groupée':'Simuler une offre'}</h2>
      <form class="form-grid" id="offer-form">
        <fieldset class="span-2 listing-picker">
          <legend>Annonces concernées</legend>
          <label>Rechercher une annonce<input name="search" type="search" placeholder="Titre, article ou référence"></label>
          <p id="offer-empty" class="muted hidden">Aucune annonce ne correspond à la recherche.</p>
          <div class="listing-picker-options">${offers.map((offer,index)=>`
            <label class="listing-option">
              <input type="checkbox" name="offers" value="${index}">
              <span><strong>${escapeHtml(offer.title)}</strong><small>${offer.count} ${offer.count===1?'article':'articles'} · Achat ${euro(offer.cost)}</small></span>
            </label>`).join('')}</div>
        </fieldset>
        <label class="span-2">${recording?'Montant total accepté':'Montant total proposé'}<input name="price" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0,00 €"></label>
        <div class="span-2" aria-live="polite">
          <p id="offer-selection" class="muted"></p>
          <div class="detail-grid offer-results">
            <div class="detail"><small>Coût d’achat total</small><strong id="offer-cost">—</strong></div>
            <div class="detail"><small>Marge brute estimée</small><strong id="offer-margin">—</strong></div>
            <div class="detail"><small>Rentabilité sur coût d’achat</small><strong id="offer-rate">—</strong></div>
          </div>
          <p class="muted">Estimation hors frais et livraison.</p>
        </div>
        <div class="form-actions">
          <button type="button" class="btn secondary" data-close>Fermer</button>
          <button type="submit" class="btn primary hidden">Continuer vers la vente</button>
        </div>
      </form>`);

    const form=$('#offer-form');
    const options=$$('.listing-option',form);
    const price=form.elements.price;
    const submit=$('button[type="submit"]',form);
    const selection=()=>$$('input[name="offers"]:checked',form).map(input=>offers[Number(input.value)]);

    const update=()=>{
      const selected=selection();
      const units=selected.reduce((sum,offer)=>sum+offer.count,0);
      $('#offer-selection').textContent=selected.length?
        `${selected.length} ${selected.length===1?'annonce':'annonces'} · ${units} ${units===1?'article':'articles'}`:
        'Sélectionne les annonces incluses dans l’offre.';
      const cost=selected.reduce((sum,offer)=>sum+Math.round(offer.cost*100),0);
      const offered=Math.round(price.valueAsNumber*100);
      const margin=selected.length&&price.validity.valid&&Number.isFinite(offered)?offered-cost:null;
      $('#offer-cost').textContent=selected.length?euro(cost/100):'—';
      const marginOutput=$('#offer-margin');
      marginOutput.textContent=margin===null?'—':euro(margin/100);
      marginOutput.classList.toggle('margin-positive',margin!==null&&margin>0);
      marginOutput.classList.toggle('margin-negative',margin!==null&&margin<0);
      $('#offer-rate').textContent=margin!==null&&cost>0?percent.format(margin/cost):'—';
      const canGroup=selected.length>=2&&selected.every(offer=>offer.listing);
      submit.classList.toggle('hidden',!recording&&!canGroup);
      submit.disabled=!canGroup||margin===null;
    };

    const filter=()=>{
      const query=searchText(form.elements.search.value.trim());
      let anyVisible=false;
      options.forEach((label,index)=>{
        const offer=offers[index];
        const visible=$('input',label).checked||searchText(`${offer.title} ${offer.references}`).includes(query);
        label.classList.toggle('hidden',!visible);
        anyVisible=anyVisible||visible;
      });
      $('#offer-empty').classList.toggle('hidden',anyVisible);
    };

    form.elements.search.oninput=filter;
    form.oninput=update;
    form.onsubmit=e=>{
      e.preventDefault();
      if(!submit.disabled)showGroupedSaleForm(selection().map(offer=>offer.listing),price.value);
    };
    update();
  }catch(err){toast(err.message,true)}
}

$('#new-listing').onclick=async()=>{
  try{
    const items=(await api('/api/items?status=available')).filter(
      item=>item.inventory_mode==='single'&&canSellItem(item)
    );
    if(state.view!=='listings')return;
    renderListingForm(items);
  }catch(err){toast(err.message,true)}
};

function renderListingForm(items, item=null){
  openModal(`<h2>${item?'Marquer en vente':'Créer une annonce'}</h2>
    <form id="listing-form" class="form-grid">
      <label class="span-2">Titre de l’annonce<input name="title" value="${escapeHtml(item?.designation||'')}" placeholder="Rempli quand tu sélectionnes des articles"></label>
      <label>Prix total affiché<input name="list_price" type="number" min="0" step="0.01" value="${Number(item?.list_price)>0?Number(item.list_price):''}" required></label>
      <label>Date de mise en ligne<input name="listed_date" type="date" value="${today()}" required></label>
      <fieldset class="span-2 listing-picker${item?' hidden':''}">
        <legend>Articles du stock</legend>
        <label>Rechercher un article<input id="listing-search" type="search" placeholder="Désignation, référence ou catégorie"></label>
        <p id="listing-selection" class="muted" aria-live="polite"></p>
        <p id="listing-no-match" class="muted hidden">Aucun article ne correspond à la recherche.</p>
        <div class="listing-picker-options">${items.map(candidate=>`
          <label class="listing-option">
            <input type="checkbox" name="item_ids" value="${candidate.id}" ${item?.id===candidate.id?'checked':''}>
            <span><strong>${escapeHtml(candidate.designation)}</strong><small>${escapeHtml(candidate.code)}${candidate.category_name?' · '+escapeHtml(candidate.category_name):''}</small></span>
          </label>`).join('')}</div>
      </fieldset>
      <div class="form-actions"><button type="button" class="btn secondary" data-close>Annuler</button><button type="submit" class="btn primary" disabled>${item?'Confirmer la mise en vente':'Enregistrer l’annonce'}</button></div>
    </form>`);
  const form=$('#listing-form');
  const submit=$('button[type="submit"]',form);
  const title=$('input[name="title"]',form);
  let previousTitle='';
  const itemsById=new Map(items.map(item=>[String(item.id),item]));
  const selection=()=>$$('input[name="item_ids"]:checked',form).map(input=>itemsById.get(input.value));
  const updateSelection=()=>{
    const selected=selection();
    const count=selected.length;
    const generatedTitle=listingTitle(selected);
    if(!title.value.trim()||title.value===previousTitle)title.value=generatedTitle;
    previousTitle=generatedTitle;
    $('#listing-selection').textContent=items.length?`${count} article(s) sélectionné(s)`:'Aucun article unitaire disponible dans le stock.';
    submit.disabled=count===0;
  };
  form.onchange=e=>{if(e.target.name==='item_ids')updateSelection()};
  updateSelection();
  $('#listing-search').oninput=e=>{
    const query=searchText(e.target.value.trim());
    let found=false;
    $$('.listing-option',form).forEach(label=>{
      const visible=searchText(label.textContent).includes(query)||$('input',label).checked;
      label.classList.toggle('hidden',!visible);
      found=found||visible;
    });
    $('#listing-no-match').classList.toggle('hidden',found||!items.length);
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    const data=new FormData(form);
    const payload={...Object.fromEntries(data),item_ids:data.getAll('item_ids').map(Number)};
    payload.title=title.value.trim()||listingTitle(selection());
    submit.disabled=true;
    const saved=await saveListing('/api/sale-listings',payload,item?'Article marqué en vente.':'Annonce enregistrée.');
    if(!saved&&form.isConnected)updateSelection();
  };
}

function listingTitle(items){
  if(items.length===0)return '';
  if(items.length===1)return items[0].designation;
  const designations=items.map(item=>item.designation.split(/\s+[–—-]\s+/));
  const prefix=designations[0][0];
  const samePrefix=designations.every(parts=>parts.length>1&&searchText(parts[0])===searchText(prefix));
  const names=samePrefix?designations.map(parts=>parts.slice(1).join(' – ')):items.map(item=>item.designation);
  const category=items.every(item=>searchText((item.category_name||'').trim())==='cd')?'CD':'articles';
  return `Lot de ${items.length} ${category} – ${samePrefix?prefix+' – ':''}${names.join(' & ')}`;
}

function searchText(value){
  return value.toLocaleLowerCase('fr').normalize('NFD').replace(/\p{Diacritic}/gu,'');
}

function showListing(id){
  const listing=state.listings.find(entry=>entry.id===id);
  if(!listing)return;
  if(listing.sale_group_id)return showSaleGroup(listing.sale_group_id);
  const active=listing.status==='active', pending=listing.status==='pending';
  openModal(`<h2>${escapeHtml(listing.title)}</h2>
    <p class="muted">${listing.sale_platform?escapeHtml(listing.sale_platform)+' · ':''}Mise en ligne le ${fmtDate(listing.listed_date)}</p>
    <div class="detail-grid">
      <div class="detail"><small>Prix affiché</small><strong>${euro(listing.list_price)}</strong></div>
      ${listing.sale_price==null?'':`<div class="detail"><small>Prix de vente</small><strong>${euro(listing.sale_price)}</strong></div>`}
    </div>
    <ul class="listing-contents">${listing.items.map(item=>`
      <li><span><strong>${escapeHtml(item.designation)}</strong><small>${escapeHtml(item.code)}</small></span>
        <button class="tiny-btn" data-listing-item="${item.id}">Voir la fiche</button></li>`).join('')}
    </ul>
    <div class="modal-action-row">
      ${active?`<button class="btn primary" id="sell-listing">Enregistrer la vente</button>
        <button class="btn secondary" data-listing-action="withdraw">Retirer l’annonce</button>`:''}
      ${pending?`<button class="btn primary" data-listing-action="finalize-sale">Finaliser la vente</button>
        <button class="btn secondary" data-listing-action="cancel-sale">Annuler la vente</button>`:''}
    </div>`);
  $$('[data-listing-item]').forEach(button=>button.onclick=()=>showItem(Number(button.dataset.listingItem)));
  if(active)$('#sell-listing').onclick=()=>showListingSale(listing);
  const actions={
    withdraw:['Retirer cette annonce et libérer ses articles ?', 'Annonce retirée.'],
    'finalize-sale':['Finaliser cette vente et l’intégrer aux résultats ?', 'Vente finalisée.'],
    'cancel-sale':['Annuler la vente et réactiver l’annonce dans ton suivi ?', 'Vente annulée.']
  };
  $$('[data-listing-action]').forEach(button=>button.onclick=async()=>{
    const action=button.dataset.listingAction;
    const [question,message]=actions[action];
    if(!confirm(question))return;
    button.disabled=true;
    await saveListing(`/api/sale-listings/${id}/${action}`,{},message);
    button.disabled=false;
  });
}

function groupSaleTotal(members){
  return members.reduce((cents,listing)=>cents+Math.round(listing.sale_price*100),0)/100;
}

function showSaleGroup(id){
  const members=state.listings.filter(listing=>listing.sale_group_id===id);
  if(!members.length)return;
  const pending=members[0].status==='pending';
  openModal(`<h2>Vente groupée</h2>
    <p class="muted">${members.length} annonces · ${escapeHtml(members[0].sale_platform)}</p>
    <div class="detail-grid"><div class="detail"><small>Prix total vendu</small><strong>${euro(groupSaleTotal(members))}</strong></div></div>
    <ul class="listing-contents">${members.map(listing=>`<li><span><strong>${escapeHtml(listing.title)}</strong><small>${listing.items.length} article(s)</small></span></li>`).join('')}</ul>
    ${pending?`<div class="modal-action-row">
      <button type="button" class="btn primary" data-group-action="finalize-sale">Finaliser la vente groupée</button>
      <button type="button" class="btn secondary" data-group-action="cancel-sale">Annuler la vente groupée</button>
    </div>`:''}`);
  $$('[data-group-action]').forEach(button=>button.onclick=async()=>{
    const action=button.dataset.groupAction;
    const finalizing=action==='finalize-sale';
    const question=finalizing?'Finaliser la commande et l’intégrer aux résultats ?':'Annuler la vente et réactiver toutes ses annonces ?';
    if(!confirm(question))return;
    button.disabled=true;
    await saveListing(`/api/sale-groups/${id}/${action}`,{},finalizing?'Vente groupée finalisée.':'Vente groupée annulée.');
    button.disabled=false;
  });
}

function listingSaleFields(price,minimumDate,platform=''){
  return `<label>Prix total vendu<input name="sale_price" type="number" min="0" step="0.01" value="${escapeHtml(price)}" required></label>
    <label>Date de vente<input name="sale_date" type="date" value="${today()}" min="${escapeHtml(minimumDate)}" required></label>
    <label class="span-2">Plateforme<select name="platform" required><option value="">Sélectionner…</option>${Object.keys(platformColors).map(p=>`<option ${p===platform?'selected':''}>${p}</option>`).join('')}</select></label>
    <label class="span-2">Référence de transaction<input name="transaction_ref" placeholder="Facultatif"></label>`;
}

function showGroupedSaleForm(listings,price){
  const earliestDate=listings.map(listing=>listing.listed_date).sort().at(-1);
  openModal(`<h2>Confirmer la vente groupée</h2><p class="muted">${listings.length} annonces dans cette commande.</p>
    <form id="group-sale-form" class="form-grid">
      ${listingSaleFields(price,earliestDate)}
      <div class="form-actions"><button type="button" class="btn secondary" data-close>Annuler</button><button type="submit" class="btn primary">Enregistrer la vente groupée</button></div>
    </form>`);
  $('#group-sale-form').onsubmit=async e=>{
    e.preventDefault();
    const button=$('button[type="submit"]',e.target);
    const payload={...Object.fromEntries(new FormData(e.target)),listing_ids:listings.map(listing=>listing.id)};
    button.disabled=true;
    await saveListing('/api/sale-groups',payload,'Vente groupée enregistrée.');
    button.disabled=false;
  };
}

function showListingSale(listing){
  openModal(`<h2>Enregistrer la vente</h2><p class="muted">${escapeHtml(listing.title)}</p>
    <form id="listing-sale-form" class="form-grid">
      ${listingSaleFields(listing.list_price,listing.listed_date,listing.platform)}
      <div class="form-actions"><button type="button" class="btn secondary" id="back-to-listing">Retour</button><button type="submit" class="btn primary">Confirmer la vente en cours</button></div>
    </form>`);
  $('#back-to-listing').onclick=()=>showListing(listing.id);
  $('#listing-sale-form').onsubmit=async e=>{
    e.preventDefault();
    const button=$('button[type="submit"]',e.target);
    button.disabled=true;
    await saveListing(`/api/sale-listings/${listing.id}/sell`,Object.fromEntries(new FormData(e.target)),'Vente enregistrée.');
    button.disabled=false;
  };
}

async function saveListing(path,payload,message){
  try{
    await api(path,{method:'POST',body:JSON.stringify(payload)});
  }catch(err){
    toast(err.message,true);
    return false;
  }
  closeModal();
  toast(message);
  const views=[loadListings(),loadItems(),loadDashboard()];
  if(state.view==='to-list')views.push(loadToList());
  await Promise.allSettled(views);
  return true;
}

async function loadTop(){state.top=await api('/api/top-sales?platform='+encodeURIComponent($('#top-platform').value));renderTop()}
$('#top-platform').onchange=loadTop;$$('#top-sort button').forEach(b=>b.onclick=()=>{state.topSort=b.dataset.sort;$$('#top-sort button').forEach(x=>x.classList.toggle('active',x===b));renderTop()});
function renderTop(){
  let sales=[...(state.top?.sales||[])];const sorter={opportunity:(a,b)=>b.opportunity_score-a.opportunity_score,margin:(a,b)=>b.margin-a.margin,speed:(a,b)=>a.sale_days-b.sale_days}[state.topSort];sales.sort(sorter);
  const best=sales[0],total=sales.reduce((s,x)=>s+x.margin,0),avgDays=sales.length?sales.reduce((s,x)=>s+x.sale_days,0)/sales.length:0;
  $('#top-summary').innerHTML=[['Marge cumulée',euro(total)],['Délai moyen',sales.length?Math.round(avgDays)+' jours':'—'],['Meilleure vente',best?escapeHtml(best.designation):'—']].map(x=>`<div class="summary-chip"><p>${x[0]}</p><strong>${x[1]}</strong></div>`).join('');
  $('#top-grid').innerHTML=sales.length?sales.slice(0,9).map((i,n)=>`<article class="top-card"><span class="rank">${String(n+1).padStart(2,'0')}</span><div class="score-ring">${i.opportunity_score}</div><h3>${escapeHtml(i.designation)}</h3><span class="meta">${i.platform} · ${fmtDate(i.sale_date)}</span><div class="top-metrics"><div><span>Marge</span><strong class="margin-positive">+${euro(i.margin)}</strong></div><div><span>Taux</span><strong>${i.margin_rate}%</strong></div><div><span>Vendu en</span><strong>${i.sale_days} j</strong></div></div><button class="btn secondary" data-watch-item="${i.id}">◎ Rechercher de nouveau</button></article>`).join(''):'<div class="empty">Enregistrez quelques ventes pour révéler vos meilleures opportunités.</div>';
  $('#repeat-grid').innerHTML=state.top.repeats.length?state.top.repeats.map(r=>`<div class="repeat-card"><strong>${escapeHtml(r.product_name)}</strong><p>${r.sales_count} ventes · marge moyenne ${euro(r.average_margin)} · ${Math.round(r.average_days)} jours en moyenne</p></div>`).join(''):'<div class="empty">Les produits vendus plusieurs fois seront regroupés ici.</div>';
  $$('[data-watch-item]').forEach(b=>b.onclick=()=>showWatchForm(sales.find(x=>x.id===Number(b.dataset.watchItem))));
}

async function loadWatch(){state.watch=await api('/api/watchlist');$('#nav-watch').textContent=state.watch.filter(x=>x.active).length;renderWatch()}
function renderWatch(){
  $('#watch-grid').innerHTML=state.watch.length?state.watch.map(w=>`<article class="watch-card"><div class="card-head"><div><p class="eyebrow">${escapeHtml(w.category_name||'PRODUIT')}</p><h3>${escapeHtml(w.product_name)}</h3></div><span class="status ${w.active?'en_vente':'retire'}">${w.active?'Active':'Pause'}</span></div><div class="watch-data"><div class="watch-stat"><small>Prix maximal</small><strong>${w.max_purchase_price!=null?euro(w.max_purchase_price):'À définir'}</strong></div><div class="watch-stat"><small>Marge historique</small><strong>${w.average_margin!=null?euro(w.average_margin):'—'}</strong></div><div class="watch-stat"><small>Revente moyenne</small><strong>${w.average_sale_price!=null?euro(w.average_sale_price):'—'}</strong></div><div class="watch-stat"><small>Délai moyen</small><strong>${w.average_days!=null?Math.round(w.average_days)+' jours':'—'}</strong></div></div><div class="tags">${w.platforms.map(p=>`<span class="tag">${p}</span>`).join('')}</div><button class="btn secondary wide" data-edit-watch="${w.product_id}" style="margin-top:14px">Modifier les critères</button></article>`).join(''):'<div class="empty"><strong>Aucun produit à rechercher</strong><p>Depuis une vente ou l’onglet Top ventes, cliquez sur « Rechercher de nouveau ».</p></div>';
  $$('[data-edit-watch]').forEach(b=>b.onclick=()=>showWatchForm(null,state.watch.find(x=>x.product_id===Number(b.dataset.editWatch))));
}
function showWatchForm(item,watch=null){
  const pid=watch?.product_id||item?.product_id,name=watch?.product_name||item?.product_name||item?.designation;if(!pid)return;
  const platforms=watch?.platforms||['Vinted','Leboncoin','eBay'];
  openModal(`<p class="eyebrow accent">CRITÈRES DE RECHERCHE</p><h2>${escapeHtml(name)}</h2><p class="muted">Ces réglages serviront aux futurs connecteurs automatiques.</p><form id="watch-form" class="form-grid"><label class="span-2">Mots-clés<input name="keywords" value="${escapeHtml(watch?.keywords||name)}"></label><label class="span-2">Mots à exclure<input name="excluded_words" value="${escapeHtml(watch?.excluded_words||'')}" placeholder="HS, cassé, incomplet…"></label><label>Prix d’achat maximal<input name="max_purchase_price" type="number" min="0" step="0.01" value="${watch?.max_purchase_price??item?.purchase_price??''}"></label><label>Marge minimale<input name="min_margin" type="number" min="0" step="0.01" value="${watch?.min_margin??item?.margin??''}"></label><label class="span-2">État recherché<input name="desired_condition" value="${escapeHtml(watch?.desired_condition||'')}" placeholder="Ex. Très bon état, complet"></label><div class="span-2"><p class="eyebrow">PLATEFORMES</p>${['Vinted','Leboncoin','eBay'].map(p=>`<label class="check-row"><input type="checkbox" name="platform" value="${p}" ${platforms.includes(p)?'checked':''}> ${p}</label>`).join('')}</div><label class="span-2">Notes<textarea name="notes">${escapeHtml(watch?.notes||'')}</textarea></label><label class="span-2 check-row"><input type="checkbox" name="active" ${watch?.active===0?'':'checked'}> Recherche active</label><div class="form-actions"><button type="button" class="btn secondary" data-close>Annuler</button><button class="btn primary">Enregistrer les critères</button></div></form>`);
  $('#watch-form').onsubmit=async e=>{e.preventDefault();const fd=new FormData(e.target),payload=Object.fromEntries(fd);payload.product_id=pid;payload.platforms=fd.getAll('platform');payload.active=fd.has('active');try{await api('/api/watchlist',{method:'POST',body:JSON.stringify(payload)});closeModal();await loadWatch();toast('Critères de recherche enregistrés.')}catch(err){toast(err.message,true)}};
}

async function loadAccounting(){const q=accountingQuery();const d=await api('/api/accounting?'+q);$('#accounting-kpis').innerHTML=[['Total des achats',d.summary.purchases,`${d.summary.purchase_count} opération(s)`],['Chiffre d’affaires',d.summary.revenue,`${d.summary.sale_count} vente(s)`],['Marge brute',d.summary.margin,'sur les ventes de la période']].map(x=>`<div class="accounting-kpi"><span>${x[0]}</span><strong>${euro(x[1])}</strong><small class="muted">${x[2]}</small></div>`).join('');$('#accounting-tbody').innerHTML=d.rows.length?d.rows.map(r=>`<tr><td>${fmtDate(r.date)}</td><td><span class="status ${r.kind==='vente'?'vendu':'en_vente'}">${r.kind}</span></td><td>${r.code}</td><td><strong>${escapeHtml(r.designation)}</strong></td><td>${escapeHtml(r.category||'—')}</td><td>${r.platform||'—'}</td><td>${euro(r.amount)}</td><td>${r.margin!=null?`<span class="margin-positive">+${euro(r.margin)}</span>`:'—'}</td></tr>`).join(''):'<tr><td colspan="8" class="empty">Aucune opération sur cette période.</td></tr>'}
function accountingQuery(){return new URLSearchParams({start:$('#accounting-start').value,end:$('#accounting-end').value,platform:$('#accounting-platform').value,kind:$('#accounting-kind').value})}
$('#accounting-apply').onclick=loadAccounting;$('#export-csv').onclick=()=>location.href='/api/export/csv?'+accountingQuery();$('#export-pdf').onclick=()=>location.href='/api/export/pdf?'+accountingQuery();$('#export-xlsx').onclick=()=>location.href='/api/export/xlsx?'+accountingQuery();

async function loadTelegram(){
  try{
    const s=await api('/api/telegram/status');
    const pill=$('#telegram-status-pill');
    pill.className='status '+(s.running?'en_vente':s.configured?'reserve':'retire');
    pill.textContent=s.running?'Connecté':s.configured?'À activer':'Non configuré';
    $('#telegram-nav-dot').textContent=s.running?'✓':'!';
    $('#telegram-activate').classList.toggle('hidden',!s.configured||s.running);
    $('#telegram-retry').classList.toggle('hidden',!s.running);
    const link=$('#telegram-bot-link');
    link.classList.toggle('hidden',!s.running||!s.bot_name);
    if(s.running&&s.bot_name)link.href='https://t.me/'+encodeURIComponent(s.bot_name);
    $('#telegram-health-copy').textContent=s.error||(s.running?'Tu peux envoyer une photo depuis ton compte Telegram.':
      s.configured?'Active le bot pour commencer.':'Le bot est en attente de configuration sur le serveur.');
  }catch(err){toast(err.message,true)}
}
$('#telegram-activate').onclick=async event=>{
  const button=event.currentTarget;
  button.disabled=true;
  try{
    await api('/api/telegram/activate',{method:'POST',body:'{}'});
    await loadTelegram();
  }catch(err){toast(err.message,true)}
  finally{button.disabled=false;}
};
$('#telegram-retry').onclick=async event=>{
  const button=event.currentTarget;
  button.disabled=true;
  try{
    const result=await api('/api/telegram/retry',{method:'POST',body:'{}'});
    toast(result.sent?'Message envoyé dans Telegram.':'Aucune fiche prête pour le moment.');
  }catch(error){toast(error.message,true)}
  finally{button.disabled=false;}
};

boot().catch(err=>toast(err.message,true));
