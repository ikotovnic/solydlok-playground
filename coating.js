'use strict';

// Blender XYZ, mm. Share camera poses between the promo and Playground.
function savedView(xyz,aim,fov,frame){
  const point=([x,y,z])=>new THREE.Vector3(x,z,-y);
  return {xyz,fov,frame,get position(){return point(xyz)},target(){return point(aim)}};
}
// SolydLok-SLU-6M-gaika_inside-7.json
const coatingView=savedView(
  [-19.61161597702781, -40.534651247972555, -83.64160023418648],
  [44.781390394723616, -24.762843508702627, -11.689628438253775],
  25.01287692,135
);
// SolydLok-SLU-6M-world-1.json
const worldView=savedView(
  [38.61418556334715, -136.4831551347478, 171.1716884389165],
  [-29.684115221678642, -12.240792318789769, 2.1807673723747385],
  25.01287692,49.64
);
const coatingDefaults={
  "enabled": true,
  "left": true,
  "right": true,
  "reverse": false,
  "wave": "#209cb4",
  "silver": "#003b4a",
  "intensity": 5.45,
  "opacity": 0.84,
  "speed": 0.18,
  "width": 0.2,
  "glow": 2.6,
  "radius": 1.1
};
const coatingRanges={
  intensity:['Яркость',0,6,.05],opacity:['Слой серебра',0,1,.01],
  speed:['Циклов/с',0,.6,.01],width:['Волна, мм',.1,2,.05],
  glow:['Свечение',0,3,.05],radius:['Ореол, мм',.2,3,.05]
};
function readCoating(raw={}){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('Неверные параметры покрытия');
  const values={...coatingDefaults};
  for(const key of Object.keys(values)){
    if(!Object.hasOwn(raw,key))continue;
    const v=raw[key],range=coatingRanges[key];
    const valid=range?Number.isFinite(v)&&v>=range[1]&&v<=range[2]:
      typeof values[key]==='boolean'?typeof v==='boolean':typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v);
    if(!valid)throw Error('Покрытие резьбы · '+key);
    values[key]=v;
  }
  return values;
}

// Both nuts share a local axis. Model rotations therefore carry the wave with the thread.
const threadShader=`
#ifdef SLU_THREAD
uniform vec4 coatMotion,coatLight;
uniform vec3 coatRed,coatSilver;
vec3 coatThread(vec3 light,vec3 p){
  if(coatMotion.x<=0.0 || p.x< -6.75 || p.x>0.1 || dot(p.yz,p.yz)>29.16)return light;
  float x=p.x+6.75;
  float a=atan(p.y,-p.z)/6.2831853;
  // helix.py: one revolution per millimetre, crest at x - a = integer + .5.
  float crest=1.0-smoothstep(.08,.46,abs(fract(p.x+13.5-a)-.5));
  float along=mix(x,6.85-x,coatMotion.w);
  float front=coatMotion.y;
  float d=abs(along-front);
  float angle=6.2831853*(a-(mix(front,6.85-front,coatMotion.w)+6.25));
  float arc=1.0-cos(angle);
  float core=(1.0-smoothstep(.0,coatMotion.z,d))*(.22+.78*exp(-3.0*arc));
  float halo=coatLight.z*exp(-2.0*d*d/(coatLight.w*coatLight.w)-arc);
  float plated=1.0-smoothstep(front-.22,front+.22,along);
  float luminance=dot(light,vec3(.2126,.7152,.0722));
  vec3 silver=coatSilver*(.14+.52*crest+.82*luminance);
  vec3 result=mix(light,silver,plated*coatLight.y);
  result+=coatRed*coatLight.x*(core+.32*halo)*(.55+.45*crest);
  return mix(light,result,coatMotion.x);
}
#endif
`;

function createCoating(model,invalidate){
  const config={},sync=[],motion=matchMedia('(prefers-reduced-motion: reduce)');
  const nuts=model.children.filter(p=>p.name.includes('SLN'));
  const light=new THREE.Vector4(),red=new THREE.Color(),silver=new THREE.Color();
  let phase=0,previous=null;
  for(const nut of nuts){
    const mat=nut.material;
    mat.defines.SLU_THREAD=1;
    const control=new THREE.Vector4(0,0,0,0);
    nut.userData.coat=control;
    Object.assign(mat.uniforms,{coatMotion:{value:control},coatLight:{value:light},
      coatRed:{value:red},coatSilver:{value:silver}});
  }
  function apply(){
    light.set(config.intensity,config.opacity,config.glow,config.radius);
    red.set(config.wave);silver.set(config.silver);
    sync.forEach(fn=>fn());
    invalidate();
  }
  function reset(values){
    Object.assign(config,readCoating(values));
    phase=0;previous=null;apply();
  }
  function update(amount,now){
    if(!config.enabled||!(config.left||config.right))amount=0;
    const run=amount>0&&!motion.matches&&config.speed>0;
    if(run&&previous!==null)phase=(phase+Math.min(.08,(now-previous)/1000)*config.speed)%1;
    previous=run?now:null;
    if(!amount)phase=0;
    const t=motion.matches ? .88 : config.speed===0 ? .4 : phase;
    // Hold the silver finish, then fade it before the next pass.
    const fade=1-THREE.MathUtils.smoothstep(t,.90,1);
    const front=-.45+9.3*Math.min(1,t/.82);
    for(const nut of nuts){
      const on=nut.userData.side<0?config.left:config.right;
      nut.userData.coat.set(on?amount*fade:0,front,config.width,Number(config.reverse));
    }
    if(run)invalidate();
  }
  const panel=document.getElementById('coatingControls');
  if(panel){
    function add(parent,tag,text){
      const el=document.createElement(tag);
      if(text)el.textContent=text;
      parent.append(el);return el;
    }
    const opts=add(panel,'div');opts.className='options';
    const colors=add(panel,'div');colors.className='hardening-palette';
    function control(parent,key,title,type){
      const label=add(parent,'label',title),input=add(label,'input');
      input.type=type;
      const check=type==='checkbox';
      const prop=check?'checked':'value';
      let output;
      if(type==='range'){
        label.className='param';
        const [,min,max,step]=coatingRanges[key];
        Object.assign(input,{min,max,step});
        output=add(label,'output');
      }
      sync.push(()=>{
        input[prop]=config[key];
        if(output)output.textContent=config[key].toLocaleString('ru-RU');
      });
      input.oninput=()=>{config[key]=output?input.valueAsNumber:input[prop];apply()};
    }
    for(const [key,title] of Object.entries({enabled:'Включить',reverse:'Реверс',left:'Гайка Л',right:'Гайка П'}))
      control(opts,key,title,'checkbox');
    control(colors,'wave','Волна','color');control(colors,'silver','Покрытие','color');
    for(const [key,[title]] of Object.entries(coatingRanges))control(panel,key,title,'range');
    add(panel,'p','Волна проходит по виткам после разборки. В промо эффект привязан к разделу о покрытии.').className='hardening-note';
    const bar=add(panel,'div');bar.className='bar';
    add(bar,'button','Ракурс резьбы').id='threadView';
    add(bar,'button','Сбросить эффект').onclick=()=>reset();
  }
  motion.addEventListener('change',invalidate);
  reset();
  return {config,reset,update};
}
