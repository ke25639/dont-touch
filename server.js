// DON'T TOUCH Battle Royale server. It decides everything; players only send where they want to move.
const http=require('http'),fs=require('fs'),crypto=require('crypto'),{WebSocketServer}=require('ws');
const MIN=+process.env.MIN||10,MAX=20,COUNT=+process.env.COUNT||10,PHASE=+process.env.PHASE||25,S=1600,HZ=30;
let stats={};try{stats=JSON.parse(fs.readFileSync('stats.json'))}catch(e){}
const SB=process.env.SUPABASE_URL,SK=process.env.SUPABASE_SERVICE_KEY; // set on the server only, never in index.html
const sb=(path,o={})=>fetch(SB+'/rest/v1/'+path,{...o,headers:{apikey:SK,Authorization:'Bearer '+SK,'Content-Type':'application/json',Prefer:'resolution=merge-duplicates'}}).then(r=>{if(!r.ok)throw Error('Supabase '+r.status);return r}).catch(e=>console.error(e.message));
let dbState=SB&&SK?'checking':'not configured';
if(SB)sb('br_stats?select=*').then(r=>r&&r.json()).then(a=>{dbState=a?'connected':'error';a&&a.forEach(x=>stats[x.key]=x.data)});
const store=(key,data)=>{fs.writeFile('stats.json',JSON.stringify(stats),()=>{});if(SB)sb('br_stats',{method:'POST',body:JSON.stringify({key,data})})};
const server=http.createServer((q,res)=>{const u=q.url.split('?')[0];if(u=='/health'){res.writeHead(200,{'Content-Type':'application/json','Access-Control-Allow-Origin':'*'});return res.end(JSON.stringify({server:'ok',database:dbState}))}if(u!='/'&&u!='/index.html'){res.writeHead(404);return res.end()}res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});fs.createReadStream(__dirname+'/index.html').pipe(res)});
const rooms=new Set(),
// damage, seconds between shots, magazine, reload seconds, range, spread, pellets
GUNS={Fist:[15,.5,0,0,36,0,1],Pistol:[18,.35,12,1.2,320,.05,1],SMG:[12,.1,30,1.6,300,.12,1],Rifle:[22,.18,30,2,450,.05,1],Shotgun:[11,.8,6,2.4,200,.22,6],Sniper:[75,1.4,5,2.8,700,.005,1]};
const send=(ws,m)=>ws.readyState==1&&ws.send(JSON.stringify(m)),all=(r,m)=>r.players.forEach(p=>send(p.ws,m));
const rnd=(a,b)=>a+Math.random()*(b-a),near=(p,x,y,w,h,d)=>Math.hypot(p.x-Math.max(x,Math.min(p.x,x+w)),p.y-Math.max(y,Math.min(p.y,y+h)))<d;
const blocked=(r,x,y,d)=>x<d||y<d||x>S-d||y>S-d||r.walls.some(w=>near({x,y},...w,d));
function lobby(r){all(r,{t:'lobby',code:r.priv?r.code:'',names:[...r.players.values()].map(p=>p.name),min:r.priv?2:MIN,left:r.state=='count'?Math.ceil(r.left):null,host:r.host})}
function join(p,m){
  for(const x of rooms)for(const q of x.players.values())if(q.key==p.key){ // same person: resume, never a second seat
    if(!q.gone)return send(p.ws,{t:'err',text:'You are already in a match or lobby.'});
    q.ws.take(q);q.ws=p.ws;q.gone=0;p.ws.take(q);send(p.ws,{t:'hi',id:q.id});return send(p.ws,startMsg(x))}
  let r;if(m.mode=='code'){r=[...rooms].find(x=>x.priv&&x.code==String(m.code).toUpperCase()&&x.state=='wait');if(!r)return send(p.ws,{t:'err',text:'No waiting room has that code.'})}
  else if(m.mode!='create')r=[...rooms].find(x=>!x.priv&&(x.state=='wait'||x.state=='count')&&x.players.size<MAX);
  if(r&&r.players.size>=MAX)return send(p.ws,{t:'err',text:'That room is full.'});
  if(!r){r={priv:m.mode=='create',code:crypto.randomBytes(3).toString('hex').toUpperCase(),players:new Map(),state:'wait',host:p.id};rooms.add(r)}
  p.room=r;r.players.set(p.id,p);lobby(r)}
function leave(p){const r=p.room;if(!r)return;if(r.state=='play'&&p.alive)out(r,p);r.players.delete(p.id);p.room=null;
  if(!r.players.size)return rooms.delete(r);if(r.host==p.id)r.host=r.players.keys().next().value;
  if(r.state=='count'&&r.players.size<MIN&&!r.priv)r.state='wait';if(r.state=='wait'||r.state=='count')lobby(r)}
const startMsg=r=>({t:'start',size:S,walls:r.walls,ids:[...r.players.values()].map(p=>[p.id,p.name,p.color])});
function begin(r){const walls=[],loot=[];
  for(let i=0;i<4;i++)for(let j=0;j<4;j++){const x=i*400+rnd(60,140),y=j*400+rnd(60,160),w=200,h=160,T=14;
    walls.push([x,y,70,T],[x+130,y,70,T],[x,y+h-T,w,T],[x,y,T,h],[x+w-T,y,T,45],[x+w-T,y+115,T,45]);
    loot.push({x:x+60,y:y+80,k:Object.keys(GUNS)[1+Math.random()*5|0]},{x:x+140,y:y+80,k:Math.random()<.5?'Medkit':'Ammo'})}
  Object.assign(r,{state:'play',time:0,walls,loot,zone:{x:800,y:800,r:1150},total:r.players.size,alive:r.players.size});
  for(let i=0;i<30;i++){const x=rnd(30,S-30),y=rnd(30,S-30);if(!blocked(r,x,y,12))loot.push({x,y,k:['Pistol','SMG','Rifle','Shotgun','Ammo','Medkit'][Math.random()*6|0]})}
  r.players.forEach(p=>{do{p.x=rnd(100,S-100);p.y=rnd(100,S-100)}while(blocked(r,p.x,p.y,14));
    Object.assign(p,{alive:true,hp:100,stam:100,dx:0,dy:0,a:0,f:false,sp:false,guns:[{k:'Fist'}],slot:0,med:1,cool:0,load:0,heal:0,kills:0})});
  all(r,startMsg(r))}
function shoot(r,p){const g=p.guns[p.slot],[dmg,gap,mag,,range,spread,n]=GUNS[g.k];if(p.cool>0||p.load>0||r.time<3)return;if(mag&&!g.mag)return reload(p);
  p.cool=gap;p.heal=0;if(mag)g.mag--;const lines=[];
  for(let i=0;i<n&&r.state=='play';i++){const a=p.a+rnd(-spread,spread);let x=p.x,y=p.y,hit=null;
    for(let d=0;d<range&&!hit;d+=6){x+=Math.cos(a)*6;y+=Math.sin(a)*6;if(blocked(r,x,y,1))break;hit=[...r.players.values()].find(o=>o!=p&&o.alive&&Math.hypot(o.x-x,o.y-y)<12)}
    lines.push([Math.round(p.x),Math.round(p.y),Math.round(x),Math.round(y)]);
    if(hit){hit.hp-=dmg;hit.heal=0;if(hit.hp<=0){p.kills++;all(r,{t:'feed',text:`${p.name} eliminated ${hit.name} (${g.k})`});out(r,hit)}}}
  all(r,{t:'shot',lines,k:g.k})}
function reload(p){const g=p.guns[p.slot],c=GUNS[g.k];if(c[2]&&!p.load&&g.mag<c[2]&&g.res>0)p.load=c[3]}
function action(r,p,k){if(k=='reload')reload(p);
  if(k=='switch'){p.slot=(p.slot+1)%p.guns.length;p.load=0}
  if(k=='med'&&p.med&&p.hp<100&&!p.heal)p.heal=3;
  if(k=='pick'){const i=r.loot.findIndex(l=>Math.hypot(l.x-p.x,l.y-p.y)<30);if(i<0)return;const l=r.loot[i];
    if(l.k=='Medkit'){if(p.med>=3)return;p.med++}
    else if(l.k=='Ammo'){const g=p.guns[p.slot],c=GUNS[g.k];if(!c[2])return;g.res+=c[2]}
    else{const g={k:l.k,mag:GUNS[l.k][2],res:GUNS[l.k][2]*2};if(p.guns.length<3){p.slot=p.guns.push(g)-1}else{const at=p.slot||1,old=p.guns[at];p.guns[at]=g;p.slot=at;r.loot.push({x:p.x,y:p.y,k:old.k})}p.load=0}
    r.loot.splice(i,1)}}
function result(r,p,place){const coins=r.priv?0:(r.total-place)*3+p.kills*10+(place==1?100:0),xp=20+(r.total-place)*10+p.kills*50,s=r.priv?{}:stats[p.key]=stats[p.key]||{n:p.name,wins:0,matches:0,kills:0,best:0};
  Object.assign(s,{n:p.name,wins:s.wins+(place==1),matches:s.matches+1,kills:s.kills+p.kills,best:Math.max(s.best,Math.round(r.time)),xp:(s.xp||0)+(r.priv?0:xp),top:Math.min(s.top||99,place),total:(s.total||0)+Math.round(r.time)});if(!r.priv)store(p.key,s);
  send(p.ws,{t:'result',place,total:r.total,time:Math.round(r.time),kills:p.kills,coins,xp:r.priv?0:xp,level:1+Math.floor((s.xp||0)/200),ranked:!r.priv})}
function out(r,p){if(r.state!='play'||!p.alive)return;p.alive=false;const k=r.players.get(p.by);if(k&&k!=p&&r.time-p.byT<2)k.kills++;
  result(r,p,r.alive--);if(r.alive==1){const w=[...r.players.values()].find(x=>x.alive);r.state='end';result(r,w,1);all(r,{t:'end',winner:w.name});r.players.forEach(x=>x.room=null);rooms.delete(r)}}
function step(r,dt){r.time+=dt;
  const stage=Math.min(4,Math.floor(r.time/PHASE/2)),t=r.time/PHASE-stage*2,R=[1150,700,420,200,60,0];
  r.zone.r=Math.max(0,R[stage]-(R[stage]-R[stage+1])*Math.max(0,t-1));
  for(const p of [...r.players.values()].sort((a,b)=>a.hp-b.hp)){if(r.state!='play')return;if(!p.alive)continue;
    if(p.gone&&(p.gone+=dt)>20){out(r,p);continue}
    const moving=p.dx||p.dy,run=p.sp&&moving&&p.stam>1,v=(run?230:150)*(p.heal>0?.4:1);p.stam=Math.max(0,Math.min(100,p.stam+(run?-30:15)*dt));
    const x=p.x+p.dx*v*dt,y=p.y+p.dy*v*dt;if(!blocked(r,x,p.y,10))p.x=x;if(!blocked(r,p.x,y,10))p.y=y;
    p.cool-=dt;if(p.load>0&&(p.load-=dt)<=0){const g=p.guns[p.slot],n=Math.min(GUNS[g.k][2]-g.mag,g.res);g.mag+=n;g.res-=n;p.load=0}
    if(p.heal>0&&(p.heal-=dt)<=0){p.hp=Math.min(100,p.hp+60);p.med--;p.heal=0}
    if(p.f&&!p.gone)shoot(r,p);
    if(r.state=='play'&&p.alive&&Math.hypot(p.x-r.zone.x,p.y-r.zone.y)>r.zone.r&&(p.hp-=(3+stage*3)*dt)<=0)out(r,p)}
  if(r.state!='play')return;
  r.players.forEach(p=>{const see=o=>Math.hypot(o.x-p.x,o.y-p.y)<520,g=p.guns[p.slot]; // only send what is nearby
    send(p.ws,{t:'s',alive:r.alive,z:Math.round(r.zone.r),me:[Math.round(p.x),Math.round(p.y),Math.max(0,Math.ceil(p.hp)),Math.round(p.stam),g.k,g.mag||0,g.res||0,p.med,p.load>0?1:p.heal>0?2:0,p.kills,+p.alive],
      p:[...r.players.values()].filter(o=>o.alive&&(!p.alive||see(o))).map(o=>[o.id,Math.round(o.x),Math.round(o.y),+o.a.toFixed(2),o.guns[o.slot].k]),l:r.loot.filter(see).map(l=>[Math.round(l.x),Math.round(l.y),l.k])})})}
setInterval(()=>rooms.forEach(r=>{if(r.state=='play')return step(r,1/HZ);
  if(r.state=='wait'&&!r.priv&&r.players.size>=MIN){r.state='count';r.left=COUNT;lobby(r)}
  if(r.state=='count'){const before=Math.ceil(r.left);r.left-=1/HZ;if(r.left<=0)begin(r);else if(Math.ceil(r.left)!=before)lobby(r)}}),1000/HZ);
new WebSocketServer({server,maxPayload:500}).on('connection',ws=>{let p={ws,id:crypto.randomBytes(4).toString('hex')},n=0,since=Date.now();ws.take=q=>{p=q};send(ws,{t:'hi',id:p.id});
  ws.on('error',()=>{});ws.on('close',()=>{if(p.ws!=ws)return;if(p.room&&p.room.state=='play'&&p.alive){p.gone=.01;p.dx=p.dy=0;p.f=false}else leave(p)});
  ws.on('message',raw=>{if(Date.now()-since>1000){n=0;since=Date.now()}if(++n>60)return ws.close();let m;try{m=JSON.parse(raw)}catch(e){return}if(!m)return;const r=p.room;
    if(m.t=='join'&&!r){p.name=String(m.name||'Player').replace(/[<>]/g,'').slice(0,16);p.color=/^#[0-9a-f]{3,6}$/i.test(m.color)?m.color:'#ffffff';p.key=crypto.createHash('sha256').update(String(m.key)).digest('hex').slice(0,16);join(p,m)}
    else if(m.t=='board')send(ws,{t:'board',rows:Object.values(stats).sort((a,b)=>b.wins-a.wins||b.kills-a.kills).slice(0,20)});
    else if(!r)return;
    else if(m.t=='leave')leave(p);
    else if(m.t=='start'&&r.priv&&r.host==p.id&&r.state=='wait'&&r.players.size>=2){r.state='count';r.left=COUNT;lobby(r)}
    else if(r.state!='play'||!p.alive)return;
    else if(m.t=='in'){const x=+m.x||0,y=+m.y||0,l=Math.max(1,Math.hypot(x,y));p.dx=x/l;p.dy=y/l;p.a=+m.a||0;p.f=!!m.f;p.sp=!!m.s}
    else if(m.t=='act')action(r,p,m.k)})});
server.listen(process.env.PORT||3000,()=>console.log('DON\'T TOUCH server running'));
