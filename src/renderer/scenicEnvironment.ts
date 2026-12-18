import * as THREE from 'three'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { ENVIRONMENT_PRESETS, type EnvironmentPresetId } from './defaultWorldLook'
import { applyGroundWeatherMaterial, setGroundEnvironmentPreset } from './groundWeatherMaterial'

function noise(x: number, z: number): number {
  const hash = (a: number, b: number) => {
    const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453
    return n - Math.floor(n)
  }
  const ix = Math.floor(x), iz = Math.floor(z)
  const sx = x - ix, sz = z - iz
  const u = sx * sx * (3 - 2 * sx), v = sz * sz * (3 - 2 * sz)
  return THREE.MathUtils.lerp(THREE.MathUtils.lerp(hash(ix,iz),hash(ix+1,iz),u),
    THREE.MathUtils.lerp(hash(ix,iz+1),hash(ix+1,iz+1),u),v)
}

function fbm(x: number, z: number): number {
  return noise(x,z) * .57 + noise(x*2.07+19,z*2.07+7) * .29 + noise(x*4.13,z*4.13) * .14
}

/** 连续的外围地形与批量植被；中心留空，环境不进入 WILD、拾取和漫游碰撞数据。 */
export function populateScenicEnvironment(group: THREE.Group, preset: EnvironmentPresetId, extent: number): THREE.MeshStandardMaterial | null {
  if (preset === 'minimal') return null
  const radius = Math.max(36,extent*3.8)
  const clearance = Math.max(12,extent*1.3+4)
  const outer = radius*2.8
  const heightAt = (x: number, z: number) => {
    const r = Math.hypot(x,z), theta = Math.atan2(z,x)
    const entry = THREE.MathUtils.smoothstep(r,clearance,clearance+radius*.45)
    const exit = 1-THREE.MathUtils.smoothstep(r,outer*.78,outer)
    const n = fbm(x/radius*4,z/radius*4)
    let height: number
    if (preset === 'alpine') {
      const ridge = Math.pow(.5+.5*Math.sin(theta*7+Math.sin(theta*3)*1.8),1.4)
      const band = Math.exp(-Math.pow((r-radius*1.85)/(radius*.58),2))
      const crags = 1-Math.abs(n*2-1)
      height = radius*(.14+ridge*.4)*band*(.65+crags*.5)
    } else if (preset === 'desert') {
      const wave = .5+.5*Math.sin(x/radius*11+z/radius*3+n*4)
      height = radius*(Math.pow(wave,2.5)*.12+n*.035)
    } else {
      height = radius*(.025+n*.13+Math.sin(theta*3+r/radius)*.025)
    }
    return Math.max(0,height*entry*exit)
  }
  const ground = new THREE.Color(preset==='alpine'?0x626971:preset==='desert'?0xb68c57:preset==='autumn'?0x706245:0x5c7541)
  const light = new THREE.Color(preset==='alpine'?0x99a0a6:preset==='desert'?0xe0bc80:preset==='autumn'?0x9c8554:0x91a362)
  const snow = new THREE.Color(0xe8edf0), soil = new THREE.Color(preset==='desert'?0x8e6842:0x77725b)
  const geometry = new THREE.BufferGeometry()
  const vertices: number[] = [], indices: number[] = [], colors: number[] = []
  const radialSegments=64, angularSegments=192
  for(let ring=0;ring<=radialSegments;ring++){
    const t=ring/radialSegments
    const r=THREE.MathUtils.lerp(clearance,outer,t)
    for(let sector=0;sector<=angularSegments;sector++){
      const angle=sector/angularSegments*Math.PI*2,x=Math.cos(angle)*r,z=Math.sin(angle)*r
      vertices.push(x,heightAt(x,z)+.012,z)
    }
  }
  for(let ring=0;ring<radialSegments;ring++)for(let sector=0;sector<angularSegments;sector++){
    const a=ring*(angularSegments+1)+sector,b=a+angularSegments+1
    indices.push(a,a+1,b,a+1,b+1,b)
  }
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3))
  geometry.setIndex(indices);geometry.computeVertexNormals()
  const normals=geometry.getAttribute('normal')
  const base=new THREE.Color(ENVIRONMENT_PRESETS[preset].groundColor)
  for(let i=0;i<vertices.length;i+=3){
    const x=vertices[i]!,y=vertices[i+1]!,z=vertices[i+2]!
    const n=fbm(x*.11,z*.11),slope=normals.getY(i/3)
    const color=ground.clone().lerp(light,n*.8).lerp(soil,(1-slope)*.45)
    if(preset==='alpine'){
      const snowline=THREE.MathUtils.smoothstep(y+(n-.5)*radius*.14,radius*.14,radius*.31)
      color.lerp(snow,snowline*THREE.MathUtils.smoothstep(slope,.22,.75))
    }
    // 内外边缘回到地面基色，并共用同一世界坐标材质，不能留下一个颜色不同的圆形底盘。
    const r=Math.hypot(x,z)
    const blend=THREE.MathUtils.smoothstep(r,clearance,clearance+radius*.35)
      *(1-THREE.MathUtils.smoothstep(r,outer*.8,outer))
    colors.push(THREE.MathUtils.lerp(1,color.r/base.r,blend),
      THREE.MathUtils.lerp(1,color.g/base.g,blend),THREE.MathUtils.lerp(1,color.b/base.b,blend))
  }
  geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
  const material=new THREE.MeshStandardMaterial({color:base,vertexColors:true,roughness:.92})
  applyGroundWeatherMaterial(material);setGroundEnvironmentPreset(material,preset)
  const terrain=new THREE.Mesh(geometry,material)
  terrain.name='ScenicTerrain';terrain.receiveShadow=true;group.add(terrain)

  // 道具必须落到实际三角面上，不能用未离散的高度公式，否则陡坡上的小石头会悬浮。
  const terrainHeightAt = (x: number,z: number) => {
    const sector=Math.floor(((Math.atan2(z,x)+Math.PI*2)%(Math.PI*2))/(Math.PI*2)*angularSegments)
    const ring=Math.floor((Math.hypot(x,z)-clearance)/(outer-clearance)*radialSegments)
    for(const row of [ring,ring-1,ring+1]){
      if(row<0||row>=radialSegments)continue
      const start=(row*angularSegments+sector)*6
      for(let triangle=0;triangle<2;triangle++){
        const a=indices[start+triangle*3]!*3,b=indices[start+triangle*3+1]!*3,c=indices[start+triangle*3+2]!*3
        const ax=vertices[a]!,az=vertices[a+2]!,bx=vertices[b]!,bz=vertices[b+2]!,cx=vertices[c]!,cz=vertices[c+2]!
        const determinant=(bz-cz)*(ax-cx)+(cx-bx)*(az-cz)
        const u=((bz-cz)*(x-cx)+(cx-bx)*(z-cz))/determinant
        const v=((cz-az)*(x-cx)+(ax-cx)*(z-cz))/determinant
        if(u>=-1e-6&&v>=-1e-6&&u+v<=1+1e-6)return vertices[a+1]!*u+vertices[b+1]!*v+vertices[c+1]!*(1-u-v)
      }
    }
    return heightAt(x,z)
  }

  // 固定种子让同一尺度重建后的布局一致，也避免截图、撤销和环境切换产生跳变。
  let seed=73129
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
  const transform=new THREE.Object3D(),color=new THREE.Color()
  const position = (min: number,max: number) => {
    const angle=random()*Math.PI*2,r=Math.sqrt(THREE.MathUtils.lerp(min*min,max*max,random()))
    return {x:Math.cos(angle)*r,z:Math.sin(angle)*r}
  }
  if(preset==='desert'||preset==='alpine'){
    const rockGeometry=new THREE.IcosahedronGeometry(1,1),points=rockGeometry.getAttribute('position')
    for(let i=0;i<points.count;i++){
      const x=points.getX(i),y=points.getY(i),z=points.getZ(i)
      const scale=.78+noise(x*3+4,z*3+y)*.45
      points.setXYZ(i,x*scale,y*scale,z*scale)
    }
    rockGeometry.computeVertexNormals()
    const rocks=new THREE.InstancedMesh(rockGeometry,new THREE.MeshStandardMaterial({color:0xffffff,roughness:1}),36)
    for(let i=0;i<rocks.count;i++){
      const {x,z}=position(clearance+2,radius*1.45),size=.35+random()*1.5
      transform.position.set(x,terrainHeightAt(x,z)+size*.28,z)
      transform.rotation.set(random()*.5,random()*Math.PI*2,random()*.4)
      transform.scale.set(size*(1+random()),size*.65,size);transform.updateMatrix();rocks.setMatrixAt(i,transform.matrix)
      rocks.setColorAt(i,color.copy(preset==='alpine'?soil:ground).lerp(light,random()*.45))
    }
    rocks.name='ScenicRocks';rocks.receiveShadow=true;group.add(rocks)
  }
  if(preset==='meadow'||preset==='autumn'){
    const treeScale=THREE.MathUtils.clamp(extent/11,.8,1.8),count=56
    const trunkGeometry=new THREE.CylinderGeometry(.1,.18,1,7)
    const crownGeometry=mergeVertices(new THREE.IcosahedronGeometry(1,2))
    const points=crownGeometry.getAttribute('position')
    for(let i=0;i<points.count;i++){
      const x=points.getX(i),y=points.getY(i),z=points.getZ(i),s=.87+noise(x*4+y,z*4)*.28
      points.setXYZ(i,x*s,y*s,z*s)
    }
    crownGeometry.computeVertexNormals()
    const trunks=new THREE.InstancedMesh(trunkGeometry,new THREE.MeshStandardMaterial({color:0x66513a,roughness:1}),count)
    const crowns=new THREE.InstancedMesh(crownGeometry,new THREE.MeshStandardMaterial({color:0xffffff,roughness:.92}),count*5)
    const palette=preset==='autumn'?[0x9a4823,0xb87529,0x876032,0xb3923d]:[0x344c25,0x45622e,0x586f35,0x697d3e]
    for(let i=0;i<count;i++){
      const {x,z}=position(clearance+radius*.12,radius*1.65),y=terrainHeightAt(x,z),s=treeScale*(.7+random()*.6)
      transform.rotation.set(0,random()*Math.PI*2,0)
      transform.position.set(x,y+1.6*s,z);transform.scale.set(s,3.2*s,s);transform.updateMatrix();trunks.setMatrixAt(i,transform.matrix)
      for(let j=0;j<5;j++){
        const angle=j*Math.PI*.5+i,spread=j===4?0:.75*s
        transform.position.set(x+Math.cos(angle)*spread,y+(j===4?4:3.2+random()*.7)*s,z+Math.sin(angle)*spread)
        transform.scale.set((.85+random()*.4)*s,(1.1+random()*.4)*s,(.85+random()*.4)*s)
        transform.updateMatrix();crowns.setMatrixAt(i*5+j,transform.matrix)
        crowns.setColorAt(i*5+j,color.setHex(palette[i%palette.length]!).multiplyScalar(.85+random()*.3))
      }
    }
    trunks.name='ScenicTrunks';crowns.name='ScenicCanopies';group.add(trunks,crowns)

    const grassGeometry=new THREE.BufferGeometry(),bladeVertices: number[]=[],bladeColors: number[]=[]
    const baseColor=new THREE.Color(preset==='autumn'?0x777044:0x536a2d),tipColor=new THREE.Color(preset==='autumn'?0xa58d51:0x9ea75a)
    for(let blade=0;blade<4;blade++){
      const angle=blade*2.4,dx=Math.cos(angle)*.035,dz=Math.sin(angle)*.035,bendX=Math.sin(angle)*.07,bendZ=Math.cos(angle)*.07
      const verts=[[-dx,0,-dz],[dx,0,dz],[bendX-dx*.55,.2,bendZ-dz*.55],
        [dx,0,dz],[bendX+dx*.55,.2,bendZ+dz*.55],[bendX-dx*.55,.2,bendZ-dz*.55],
        [bendX-dx*.55,.2,bendZ-dz*.55],[bendX+dx*.55,.2,bendZ+dz*.55],[bendX*1.8,.36,bendZ*1.8]]
      for(const vertex of verts){bladeVertices.push(...vertex);color.copy(baseColor).lerp(tipColor,vertex[1]!/.36);bladeColors.push(color.r,color.g,color.b)}
    }
    grassGeometry.setAttribute('position',new THREE.Float32BufferAttribute(bladeVertices,3))
    grassGeometry.setAttribute('color',new THREE.Float32BufferAttribute(bladeColors,3));grassGeometry.computeVertexNormals()
    const grass=new THREE.InstancedMesh(grassGeometry,new THREE.MeshStandardMaterial({vertexColors:true,roughness:1,side:THREE.DoubleSide}),1100)
    for(let i=0;i<grass.count;i++){
      const {x,z}=position(clearance+.6,radius*1.25),s=.6+random()*.9
      transform.position.set(x,terrainHeightAt(x,z)+.003,z);transform.rotation.set(0,random()*Math.PI*2,0);transform.scale.setScalar(s)
      transform.updateMatrix();grass.setMatrixAt(i,transform.matrix)
    }
    grass.name='ScenicGrass';grass.receiveShadow=true;group.add(grass)
  }
  // 静态环境无需每帧重新计算局部矩阵；世界矩阵仍跟随环境整体平移。
  group.traverse(object=>{if(object!==group){object.updateMatrix();object.matrixAutoUpdate=false}})
  return material
}
