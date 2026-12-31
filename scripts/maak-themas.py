#!/usr/bin/env python3
"""Maakt de muziek per soort animatie (snd/<thema>-*.mp3), gespeeld door opgenomen orkestinstrumenten.
Klanken: VSCO 2 Community Edition van Versilian Studios, CC0 (publiek domein): https://github.com/sgossner/VSCO-2-CE
Nodig: numpy, scipy, ffmpeg en een kopie van die map (ruim 2,5 GB, niet in deze repo).
Gebruik: python3 scripts/maak-themas.py <map VSCO-2-CE> [thema ...]
Per thema: k = klap bij een kaart, t = grote klap (laatste kaart), a = rustige laag, b = volle laag (loopt gelijk met a).
Stijl (Floris): thematisch, volwassen, filmisch. Niet dreigend, niet kinderlijk: geen belletjes, geen huppelende deuntjes. Alles past op D.
"""
import numpy as np, sys, os, re, glob, subprocess, warnings
from scipy.io import wavfile
from scipy.ndimage import map_coordinates, spline_filter1d, uniform_filter1d
warnings.filterwarnings('ignore'); SR=44100; LIB=sys.argv[1].rstrip('/')+'/'; OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','snd'); WAV='/tmp/snd'; os.makedirs(WAV,exist_ok=True)
rng=np.random.default_rng(31); TOON=dict(C=0,D=2,E=4,F=5,G=7,A=9,B=11); T=lambda d:np.arange(int(d*SR))/SR

# ---------- instrumenten ----------
def lees(p):
    sr,x=wavfile.read(p); x=x.astype(float)/(np.iinfo(x.dtype).max if x.dtype.kind=='i' else 1)
    if x.ndim==1: x=np.stack([x,x],1)
    a=abs(x).max(1); return x[max(0,int(np.argmax(a>a.max()*.06))-int(.004*SR)):]
def cent(x,f0):
    """hoeveel cent de opname naast de toon zit, met de octaaf die het best past"""
    m=x[int(.3*SR):int(1.1*SR)].mean(1); m=m if len(m)>9000 else x[:20000].mean(1); n=2**19; X=np.log(1e-9+abs(np.fft.rfft(m*np.hanning(len(m)),n))); st=SR/n
    return max((sum(X[int(f0*2**(c/1200)*h/st+.5)] for h in range(1,7)),c) for c in range(-40,41,2))[1]
class Instr:
    def __init__(s,map_,oct_=12,laag=None,filt_=''):
        s.d={}; s.oct=oct_; s.c={}; s.n=0; s.lang='sus' in map_.lower()
        for p in sorted(glob.glob(LIB+map_+'/*.wav')):
            m=re.search(r'_([A-G])(#?)(-?\d)[_.]',os.path.basename(p)); v=re.search(r'_v(\d)|_(pp|mf|f)_',os.path.basename(p))
            if not m or filt_ not in p: continue
            s.d.setdefault(12*(int(m[3])+1)+TOON[m[1]]+(m[2]=='#')+oct_,{}).setdefault((v and(v[1] or v[2])) or '1',[]).append(p)
        s.laag=laag
    def pak(s,nt,hard):
        r=min(s.d,key=lambda k:(abs(k-nt),k)); L=s.d[r]; ks=sorted(L,key=lambda k:{'pp':1,'mf':2,'f':3}.get(k) or int(k)); k=ks[min(len(ks)-1,int(hard*len(ks)))]; s.n+=1; p=L[k][s.n%len(L[k])]
        if p not in s.c:
            x=lees(p); w=int(.4*SR); e=uniform_filter1d((x**2).mean(1),w,mode='constant')[::400]; s.c[p]=(spline_filter1d(x/np.sqrt(max(e.max(),1e-12))*.12,axis=0),cent(x,440*2**((r-69)/12)),np.sqrt(np.maximum(0,e/e.max())))
        return r,s.c[p]
    def speel(s,nt,d,hard=.7,inz=.02,uit=.25,vorm=None,start=0.):
        r,(x,c,e)=s.pak(nt,hard); q=2**((nt-r-c/100+rng.normal()*.03)/12); n=int((d+uit)*SR); i0=start*SR
        ok=np.nonzero(e>.3)[0]; eind=max((ok[-1] if len(ok) else 0)*400,int(.3*SR)); lang=(eind-i0)/q
        def stuk(m,van): return np.stack([map_coordinates(x[:,k],[van+np.arange(m)*q],order=3,mode='constant',prefilter=False) for k in(0,1)],1)
        if n<=lang or not s.lang: y=stuk(n,i0)
        else: # langer dan de opname: opnieuw aanstrijken met een lange overgang
            y=np.zeros((n,2)); o=int(min(.7*SR,lang*.3)); at=0; van=i0
            while at<n:
                m=int(min(n-at,(eind-van)/q)); z=stuk(m,van); g=np.ones(m)
                if at: g[:o]=np.sin(np.linspace(0,np.pi/2,o))[:m]
                if at+m<n: g[-o:]*=np.cos(np.linspace(0,np.pi/2,o))
                y[at:at+m]+=z*g[:,None]; at+=max(m-o,SR//4); van=int(.6*SR)
        t=np.arange(n)/SR; g=np.minimum(1,t/max(inz,.002))*np.clip((d+uit-t)/uit,0,1)**1.4
        if vorm: g=g*vorm(np.clip(t/d,0,1))
        return y*g[:,None]
def pan(x,p):
    a=(p+1)*np.pi/4; return x*np.array([np.cos(a),np.sin(a)])*1.3
def slag(p,g=1.0,q=1.0,d=None):
    if p not in SL: x=lees(LIB+p); SL[p]=x/abs(x).max()*.5
    x=SL[p]; n=int(len(x)/q); y=x if q==1 else np.stack([map_coordinates(x[:,k],[np.arange(n)*q],order=3,mode='constant') for k in(0,1)],1)
    if d: n=min(len(y),int(d*SR)); y=y[:n]*np.minimum(1,(n-np.arange(n))/(.3*n))[:,None]
    return y*g
SL={}
P1='VSCO 1 Percussion/'
class Orkest: pass
O=Orkest()
O.vl=Instr('Strings/Violin Section/susVib'); O.va=Instr('Strings/Viola Section/susvib'); O.vc=Instr('Strings/Cello Section/susvib'); O.cb=Instr('Strings/Solo Contrabass/SusVib')
O.svl=Instr('Strings/Violin Section/Spic'); O.sva=Instr('Strings/Viola Section/spic'); O.svc=Instr('Strings/Cello Section/spic'); O.pvc=Instr('Strings/Cello Section/pizzT'); O.pcb=Instr('Strings/Solo Contrabass/Pizz')
O.hn=Instr('Brass/F Horn/sus'); O.tb=Instr('Brass/Tenor Trombone/sus'); O.tu=Instr('Brass/Tuba/sus'); O.tp=Instr('Brass/Trumpet/sus'); O.cl=Instr('Woodwinds/Clarinet/susLong')
O.pn=Instr('Keys/Upright Nr1',0); O.hp=Instr('Strings/Harp',0)

# ---------- zaal, mengen, bewaren ----------
def filt(x,lo=0,hi=None,sl=12):
    X=np.fft.rfft(x,axis=0); f=np.fft.rfftfreq(len(x),1/SR); f[0]=1e-3; H=np.ones_like(f); n=sl/6
    if lo: H*=1/np.sqrt(1+(lo/f)**(2*n))
    if hi: H*=1/np.sqrt(1+(f/hi)**(2*n))
    return np.fft.irfft(X*H[:,None],len(x),axis=0)
def zaal(rt=2.6):
    """concertzaal: eerste weerkaatsingen en een staart die hoog sneller uitsterft dan laag"""
    n=int(rt*1.4*SR); t=np.arange(n)/SR; y=np.zeros((n,2))
    for lo,hi,k in((60,300,1.05),(300,1200,1.0),(1200,4000,.72),(4000,9000,.42)): y+=filt(rng.standard_normal((n,2)),lo,hi)*np.exp(-6.9*t/(rt*k))[:,None]*(1.0 if hi<4000 else .6)
    y*=np.clip((t-.018)/.05,0,1)[:,None]; y/=np.sqrt((y**2).sum(0))
    for ms,g in((17,.20),(23,.17),(31,.15),(41,.12),(53,.10)): i=int(ms*SR/1000); y[i,0]+=g*rng.choice((-1,1)); y[i+rng.integers(60,300),1]+=g*rng.choice((-1,1))
    return y
Z=zaal()
def galm(x,nat,rond):
    m=len(x) if rond else len(x)+len(Z); h=np.zeros((m,2))
    for i in range(0,len(Z),m): p=Z[i:i+m]; h[:len(p)]+=p
    return x+nat*np.fft.irfft(np.fft.rfft(x,m,axis=0)*np.fft.rfft(h,m,axis=0),m,axis=0)[:len(x)]
class Spoor:
    def __init__(s,d,rond=False): s.b=np.zeros((int(round(d*SR)),2)); s.rond=rond
    def zet(s,x,at,g=1.0,los=.008):
        i=int(round((at+(rng.normal()*los if los else 0))*SR)); n=len(s.b)
        if s.rond: np.add.at(s.b,(np.arange(len(x))+i)%n,x*g)
        else: i=max(0,i); x=x[:max(0,n-i)]; s.b[i:i+len(x)]+=x*g
def master(x,peil,piek=.9):
    """op luidheid brengen (gemiddelde over de luide delen) en pieken zacht opvangen"""
    y=filt(x,38,None,12); w=int(.4*SR); e=np.sqrt(1e-12+uniform_filter1d((filt(y,150,None,6)**2).mean(1),w,mode='constant')); y=y*(10**(peil/20)/np.percentile(e,90)); a=abs(y); k=.6
    return np.where(a>k,np.sign(y)*(k+(piek-k)*np.tanh((a-k)/(piek-k))),y)
def bewaar(naam,x,br):
    wavfile.write(f'{WAV}/{naam}.wav',SR,(np.clip(x,-1,1)*32767).astype('<i2')); subprocess.run(['ffmpeg','-v','error','-y','-i',f'{WAV}/{naam}.wav','-codec:a','libmp3lame','-b:a',br,'-map_metadata','-1',f'{OUT}/{naam}.mp3'],check=True); print(naam,round(len(x)/SR,4),flush=True)
def klap(naam,s,peil=-13,nat=.5,uit=1.2,br='128k'):
    x=galm(s.b,nat,False); n=len(x); x=x*np.minimum(1,(n-np.arange(n))/(uit*SR))[:,None]; bewaar(naam,master(x,peil),br)
def bed(naam,s,peil,nat=.45,br='128k'):
    x=master(galm(s.b,nat,True),peil,.85); p=int(.5*SR); bewaar(naam,np.concatenate([x[-p:],x,x[:p]]),br)

# ---------- bouwstenen ----------
zwel=lambda u:.55+.45*np.sin(np.pi*np.clip(u,0,1))**.8
groei=lambda u:.35+.65*u**1.5
def groep(s,ins,nt,d,at,g,hard,p,n=2,**k):
    """meerdere spelers op dezelfde noot, elk net anders"""
    for i in range(n): s.zet(pan(ins.speel(nt,d,hard,start=.02*i,**k),p+(i-(n-1)/2)*.22),at,g/np.sqrt(n),.014)
def koper(s,nt,d,at,g=1.0,hard=.8,vorm=None):
    groep(s,O.hn,nt,d,at,g,hard,-.3,3,inz=.03,uit=.35,vorm=vorm); groep(s,O.tb,nt-12 if nt>62 else nt,d,at,g*.6,hard,.3,2,inz=.03,uit=.3,vorm=vorm)
def strijkers(s,noten,d,at,g=1.0,hard=.6,inz=.35,uit=.8,vorm=zwel):
    """akkoord van laag naar hoog verdeeld over bas, cello, altviool, viool"""
    for nt in noten:
        o,p=(O.cb,.45) if nt<43 else (O.vc,.35) if nt<57 else (O.va,.12) if nt<65 else (O.vl,-.35); s.zet(pan(o.speel(nt,d,hard,inz=inz,uit=uit,vorm=vorm),p),at,g,.02)
def pauk(s,nt,at,g=1.0):
    # de pauken zijn gestemd rond A2, C3, D3, F3 en Gis3; hier omgestemd naar de gevraagde noot
    n,f=min(((2,128.),(3,146.),(4,170.)),key=lambda k:abs(12*np.log2(k[1]/(440*2**((nt-69)/12))))); s.zet(slag(f'Percussion/Timpani/Timpani{n}_Hit_v4_rr{1+int(at*7)%2}_Sum.wav',g,440*2**((nt-69)/12)/f,3.5),at,1,.004)
def trom(s,at,g=1.0,laag=True): s.zet(slag(P1+f'drums/bass/bdrum_{"fff" if g>.8 else "ff"}_1.wav',g),at,1,.003); laag and s.zet(slag(P1+'drums/other/ethnic/giant/mallet/EthnicLargeMallet_hit_ff_1.wav',g*.6,.9),at,1,.004)
def tom(s,at,g=1.0,q=1.0): s.zet(pan(slag(P1+f'drums/tenor/tenor_lower/tenor_ff_{1+int(at*13)%3}.wav',g,q),.25),at,1,.005)
def bekken(s,at,g=1.0): s.zet(filt(slag(P1+'varMetal/Cymbals/clash/crash_hit_ff_loose.wav',g),200,9000),at,1,0)
def aanzwel(s,at,g=1.0,d=1.6):
    """bekken met zachte stokken dat aanzwelt en precies op 'at' stopt"""
    x=slag(P1+'varMetal/Cymbals/susp/susp_hit_softmall_roll2_cresc.wav',g); e=uniform_filter1d((x**2).mean(1),8820,mode='constant'); i=int(e.argmax()); n=int(d*SR); y=x[max(0,i-n):i+int(.5*SR)]; m=len(y); s.zet(y*np.minimum(1,np.arange(m)/(.3*n))[:,None]*np.minimum(1,(m-np.arange(m))/(.5*SR))[:,None],at-min(i,n)/SR,1,0)

# ================= JAAR: groots en breed, heel orkest =================
def jaar():
    b=60/84; m=4*b; D=8*m; A=Spoor(D,True); B=Spoor(D,True)
    AK=[(38,50,57,62,69),(41,53,57,60,69),(36,48,55,64,67),(43,50,55,59,67)]
    for i,ak in enumerate(AK):
        o=i*2*m; strijkers(A,ak,2*m-.1,o,.75,.45,.6,1.0); strijkers(B,(ak[2]+12,ak[3]+12,ak[4]+12),2*m-.1,o,.6,.8,.4,1.0)
        for k in range(8): A.zet(pan(O.pn.speel((ak[1],ak[2],ak[3],ak[2],ak[4],ak[3],ak[2],ak[3])[k],3.2,.35,.002,1.2),(-.2,.1)[k%2]),o+k*b,.8 if k%4==0 else .5)
        for k in range(16):
            g=(1,.55,.7,.55)[k%4]; B.zet(pan(O.svc.speel((ak[1],ak[1],ak[2],ak[1])[k%4],.5,.8,.002,.3),.35),o+k*b/2,g*.95); B.zet(pan(O.sva.speel((ak[3],ak[2],ak[3],ak[2])[k%4],.5,.7,.002,.3),.05),o+k*b/2,g*.6)
        for j in(0,m): B.zet(pan(O.tu.speel(ak[0] if ak[0]>=36 else ak[0]+12,m-.2,.6,.04,.4),.25),o+j,.6); trom(B,o+j,.75); pauk(B,ak[1] if ak[1]<=53 else ak[1]-12,o+j,.5); trom(B,o+j+2.5*b,.4,False); tom(B,o+j+1.5*b,.22); tom(B,o+j+3*b,.28); tom(B,o+j+3.5*b,.34,1.1)
    for at,ln,nt in((0,.5,50),(.5,.5,57),(1,5,62),(6,2,60),(8,4,57),(12,2,60),(14,2,65),(16,5,64),(21,3,60),(24,4,59),(28,4,62)): koper(B,nt,ln*b-.08,at*b,1.15,.85,zwel if ln>2 else None); A.zet(pan(O.vc.speel(nt,ln*b,.6,.12,.5,zwel),.3),at*b,.55)
    aanzwel(B,D-.01,.35,2.2); bekken(B,0,.16); return A,B,D
def jaar_t(naam='jaar-t',vol=1.0):
    s=Spoor(6); trom(s,.09,1); pauk(s,50,.09,.8); bekken(s,.09,.42)
    for nt in(38,45,50,57,62,66,69,74): strijkers(s,(nt,),3.0,.09,.8,.95,.02,1.6,lambda u:1-.45*u)
    for nt in(50,57,62,66): koper(s,nt,2.6,.09,.8,.95,lambda u:1-.5*u)
    s.zet(O.tu.speel(38,2.6,.9,.02,1.0),.09,.9); s.b=s.b[int(.085*SR):]; s.b=np.concatenate([s.b,np.zeros((6*SR-len(s.b),2))]); klap(naam,s,-12)
def jaar_k():
    s=Spoor(3.4); trom(s,.09,.85); pauk(s,50,.09,.55)
    for nt in(38,50,57): strijkers(s,(nt,),1.0,.09,.8,.9,.01,1.2,lambda u:1-.6*u)
    for nt in(50,57,62): koper(s,nt,.7,.09,.6,.75,lambda u:1-.6*u)
    s.b=np.concatenate([s.b[int(.085*SR):],np.zeros((int(.085*SR),2))]); klap('jaar-k',s,-14)

# ================= PERIODE: vooruitgang, strakke strijkers en piano =================
def periode():
    b=60/104; m=4*b; D=12*m; A=Spoor(D,True); B=Spoor(D,True)
    AK=[(38,50,57,64,69),(35,47,54,62,66),(43,50,55,62,69),(45,52,57,62,64),(38,50,57,64,69),(43,47,55,62,66)]
    for i,ak in enumerate(AK):
        o=i*2*m; strijkers(A,ak[1:4],2*m-.1,o,.5,.35,.5,.9)
        for k in range(16):
            nt=(ak[1],ak[2],ak[3],ak[2],ak[4],ak[2],ak[3],ak[2])[k%8]; A.zet(pan(O.pn.speel(nt+12 if nt<60 else nt,1.2,.4,.002,.5),(-.25,.2)[k%2]),o+k*b/2,(.75,.4,.5,.4)[k%4]); A.zet(pan(O.pcb.speel(ak[0],1.2,.7,.002,.4),.3),o+k*b/2,.9) if k in(0,3,6,8,11,14) else None
        for k in range(32): B.zet(pan(O.svc.speel(ak[1] if k%8 not in(3,6) else ak[2],.4,.75,.002,.25),.35),o+k*b/4,(.95,.4,.6,.45)[k%4]); k%2==0 and B.zet(pan(O.svl.speel((ak[3],ak[4])[k//2%2]+12 if ak[3]<67 else ak[3],.4,.6,.002,.25),-.35),o+k*b/4,.42)
        for j in(0,m): trom(B,o+j,.55); tom(B,o+j+b*1.5,.18); tom(B,o+j+b*2.5,.2,1.1); trom(B,o+j+2*b,.32,False); tom(B,o+j+b*3.5,.26,1.2)
        strijkers(B,(ak[2]+12,ak[4]+12 if ak[4]<66 else ak[4]),2*m-.1,o,.5,.7,.5,.9)
    for at,ln,nt in((0,6,57),(6,2,59),(8,6,62),(14,2,61),(16,6,59),(22,2,57),(24,8,57),(32,6,64),(38,2,62),(40,8,59)): groep(B,O.hn,nt,ln*b-.1,at*b,.95,.6,-.3,3,inz=.08,uit=.5,vorm=zwel)
    aanzwel(B,D-.01,.22,1.8); return A,B,D
def periode_k():
    s=Spoor(3.0); trom(s,.09,.65); 
    for nt in(38,50,57,62): s.zet((O.svc if nt>=36 else O.svc).speel(nt,.7,.95,.002,.5),.09,1.1)
    s.zet(O.pcb.speel(38,1.6,.9,.002,.8),.09,1.0); s.zet(O.pn.speel(38,2.4,.8,.002,.8),.09,1.0); s.zet(O.pn.speel(50,2.4,.8,.002,.8),.09,.8)
    s.b=np.concatenate([s.b[int(.085*SR):],np.zeros((int(.085*SR),2))]); klap('periode-k',s,-14.5)
def periode_t(): jaar_t('periode-t')

# ================= PRESTATIE: trots, koper voorop =================
def prestatie():
    b=60/88; m=4*b; D=8*m; A=Spoor(D,True); AK=[(38,50,57,62,66),(38,50,57,62,69),(34,46,58,62,65),(36,48,55,64,67),(38,50,57,62,66),(35,47,54,62,66),(34,46,58,62,65),(36,48,55,64,67)]
    for i,ak in enumerate(AK):
        o=i*m; strijkers(A,ak,m-.05,o,.7,.7,.25,.7); A.zet(O.tu.speel(ak[0] if ak[0]>=36 else ak[0]+12,m-.2,.6,.04,.4),o,.55); trom(A,o,.6); pauk(A,ak[1],o,.45); pauk(A,ak[1],o+2.5*b,.25); pauk(A,ak[1],o+3*b,.32)
        for k in range(8): A.zet(pan(O.sva.speel((ak[2],ak[3])[k%2],.5,.75,.002,.3),.1),o+k*b/2,(.75,.45)[k%2]); A.zet(pan(O.svc.speel(ak[1],.5,.75,.002,.3),.35),o+k*b/2,(.8,.5)[k%2])
        for k in(2,3): tom(A,o+(2+k/2)*b,.2+.05*k)
    for at,ln,nt in((0,3,57),(3,1,62),(4,4,66),(8,3,65),(11,1,62),(12,4,64),(16,3,57),(19,1,62),(20,4,66),(24,2,65),(26,2,70),(28,4,67)): koper(A,nt,ln*b-.08,at*b,1.15,.85,zwel if ln>2 else None); at>=16 and A.zet(pan(O.tp.speel(nt+12 if nt<65 else nt,ln*b-.08,.4,.04,.35,zwel),-.1),at*b,.4)
    aanzwel(A,D-.01,.3,2.0); return A,None,D
def prestatie_k():
    s=Spoor(4.5); b=.17; trom(s,.09,.9); pauk(s,50,.09,.7); bekken(s,.09,.25)
    for nt in(38,50,57,62,66): koper(s,nt,1.7,.09,.7,.9,lambda u:1-.5*u); strijkers(s,(nt,nt+12),1.8,.09,.5,.9,.02,1.2,lambda u:1-.5*u)
    s.b=np.concatenate([s.b[int(.085*SR):],np.zeros((int(.085*SR),2))]); klap('prestatie-k',s,-13)

# ================= ONTDEKKING: nieuwsgierig en helder, piano, harp en lage pizzicato =================
def ontdekking():
    b=60/76; m=4*b; D=8*m; A=Spoor(D,True); AK=[(38,50,57,64,69),(35,47,57,62,66),(43,50,54,59,69),(45,52,57,62,64)]
    for i,ak in enumerate(AK):
        o=i*2*m; strijkers(A,ak[:4],2*m-.1,o,.55,.35,.9,1.2)
        for k in range(16): A.zet(pan(O.hp.speel((ak[1],ak[2],ak[3],ak[4],ak[3]+12,ak[4],ak[3],ak[2])[k%8],2.2,.6,.002,.8),(-.35,-.1,.1,.3)[k%4]),o+k*b/2,(.6,.38,.45,.38)[k%4])
        for j in(0,1.5,4,5.5): A.zet(pan(O.pcb.speel(ak[0],1.6,.6,.002,.6),.3),o+j*b,.85)
        for j,nt in((0,ak[1]),(0,ak[2]),(3,ak[4]),(6,ak[3])): A.zet(pan(O.pn.speel(nt,4.0,.4,.002,1.5),-.1),o+j*b,.75)
        trom(A,o,.2,False)
    for at,ln,nt in((1,3,69),(4,3.6,66),(9,3,66),(12,3.6,62),(17,2,66),(19,1,64),(20,3.6,69),(25,3,64),(28,3.4,62)): A.zet(pan(O.cl.speel(nt,ln*b,.5,.08,.5,zwel),-.15),at*b,.62)
    return A,None,D
def ontdekking_k():
    s=Spoor(3.6); trom(s,.09,.35,False)
    for i,nt in enumerate((38,45,50,57,64,69)): s.zet(pan(O.hp.speel(nt,3,.6,.002,1.2),-.4+i*.16),.09+i*.028,.7,0)
    for nt in(38,50,57): s.zet(O.pn.speel(nt,3,.5,.002,1.2),.09,.8); strijkers(s,(nt,),1.6,.09,.5,.4,.12,1.2,lambda u:1-.5*u)
    s.b=np.concatenate([s.b[int(.085*SR):],np.zeros((int(.085*SR),2))]); klap('ontdekking-k',s,-16)

# ================= PERSOONLIJK: dichtbij, piano en cello =================
def persoonlijk():
    b=60/66; m=4*b; D=8*m; A=Spoor(D,True); AK=[(43,50,59,62,66),(42,50,57,62,66),(35,47,54,62,66),(45,52,57,61,64),(43,50,59,62,66),(42,50,57,62,69),(40,52,55,59,66),(45,52,57,62,64)]
    for i,ak in enumerate(AK):
        o=i*m; strijkers(A,ak[1:4],m-.05,o,.38,.2,1.0,1.4)
        for k,nt in enumerate((ak[0],ak[1],ak[2],ak[3],ak[4],ak[3],ak[2],ak[3])): A.zet(pan(O.pn.speel(nt,3.2,.3 if k else .45,.002,1.3),-.15+.05*(k%4)),o+k*b/2,(.95 if k==0 else .5),.012)
    for at,ln,nt in((0,3,62),(3,1,61),(4,4,57),(8,3,59),(11,1,57),(12,4,52),(16,3,62),(19,1,64),(20,4,66),(24,2,64),(26,2,62),(28,4,57)): A.zet(pan(O.vc.speel(nt,ln*b,.4,.16,.6,zwel),.25),at*b,.75,.015)
    return A,None,D
def persoonlijk_k():
    s=Spoor(3.6)
    for i,nt in enumerate((38,45,50,57,62)): s.zet(pan(O.pn.speel(nt,3.0,.45,.002,1.4),-.1),.02+i*.012,.9,0)
    strijkers(s,(50,57),1.8,.02,.4,.3,.4,1.3); klap('persoonlijk-k',s,-17)

PEIL=dict(jaar=(-19,-16),periode=(-19,-16),prestatie=(-17.5,),ontdekking=(-18,),persoonlijk=(-18.5,))
if __name__=='__main__':
  for th in(sys.argv[2:] or PEIL):
    a,b_,d=globals()[th](); bed(th+'-a',a,PEIL[th][0]); b_ and bed(th+'-b',b_,PEIL[th][1]); globals()[th+'_k'](); globals().get(th+'_t',lambda:0)(); print(th,'lus',round(d,5))
