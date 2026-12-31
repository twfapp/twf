#!/usr/bin/env python3
"""Maakt de soundtrack van de animaties op volledig scherm (map snd/). Alles is hier zelf berekend: geen samples, geen rechten van anderen.
Nodig: numpy en ffmpeg. Gebruik: python3 scripts/maak-muziek.py
  rise  1,25 s aanloop met drie trommels (kaarsen van het logo), hit = de klap als het logo af is, whoosh = logo vliegt weg
  card  zachte klap bij een nieuwe kaart, bed-a / bed-b = twee lagen van 19,2 s die samen lopen (a rustig, b met slagwerk, strijkers en koper)
Het TWF-deuntje: drie stijgende noten, D - A - hoge Fis, één per letter (T, W, F). Zit in hit, bed-a en bed-b. D-groot, 100 slagen per minuut.
Wens van Floris: vet, maar niet spannend of dreigend. Dus geen mineur, geen glijdende tonen, geen hartslag-trommels.
"""
import numpy as np, subprocess, os, sys, wave
SR=44100; rng=np.random.default_rng(2027); OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','snd'); WAV=sys.argv[1] if len(sys.argv)>1 else '/tmp/snd'
os.makedirs(OUT,exist_ok=True); os.makedirs(WAV,exist_ok=True)
T=lambda d:np.arange(int(d*SR))/SR
hz=lambda n:440*2**((n-69)/12)
def filt(x,lo=0,hi=None,sl=12):
    """zacht filter via FFT; sl = dB per octaaf"""
    X=np.fft.rfft(x,axis=0); f=np.fft.rfftfreq(len(x),1/SR); f[0]=1e-3; H=np.ones_like(f); n=sl/6
    if lo: H*=1/np.sqrt(1+(lo/f)**(2*n))
    if hi: H*=1/np.sqrt(1+(f/hi)**(2*n))
    return np.fft.irfft(X*(H[:,None] if x.ndim>1 else H),len(x),axis=0)
def ir(d,dark=4500):
    t=T(d*1.5); n=rng.standard_normal((len(t),2))*np.exp(-6.9*t/d)[:,None]; n[:int(.012*SR)]*=.15; n=filt(n,180,dark,12); return n/np.sqrt((n**2).sum(0))
def rev(x,h,wet,circ=False):
    if circ:
        k=np.zeros_like(x); m=len(x); 
        for i in range(0,len(h),m): p=h[i:i+m]; k[:len(p)]+=p
        w=np.fft.irfft(np.fft.rfft(x,axis=0)*np.fft.rfft(k,axis=0),m,axis=0)
    else:
        m=len(x)+len(h); w=np.fft.irfft(np.fft.rfft(x,m,axis=0)*np.fft.rfft(h,m,axis=0),m,axis=0)[:len(x)]
    return x+wet*w
def saw(f,t,cut,det=0,ph=None):
    """zaagtand zonder vouwfouten; cut = helderheid in Hz (getal of verloop)"""
    out=np.zeros_like(t); f=f*2**(det/1200); p=2*np.pi*(np.cumsum(f)/SR if np.ndim(f) else f*t); f=np.mean(f); K=int(min(14000,np.max(cut)*5)/f)
    for k in range(1,max(2,K+1)):
        a=1/k/(1+(k*f/cut)**2); out+=a*np.sin(k*p+(rng.random()*6.283 if ph is None else ph*k))
    return out
def pan(x,p): a=(p+1)*np.pi/4; return np.stack([x*np.cos(a),x*np.sin(a)],1)*1.2
def ens(f,t,cut,n=6,w=11):
    """een groep spelers: n licht ontstemde zagen, breed in het beeld"""
    s=np.zeros((len(t),2))
    for i in range(n): u=(i/(n-1)*2-1) if n>1 else 0; s+=pan(saw(f,t,cut,u*w+rng.normal()*1.5),u*.85)
    return s/n
def add(buf,x,at,g=1,circ=False):
    i=int(round(at*SR)); 
    if x.ndim==1: x=np.stack([x,x],1)
    m=min(len(x),220); x=x.copy(); x[-m:]*=np.linspace(1,0,m)[:,None]
    if circ:
        idx=(np.arange(len(x))+i)%len(buf); np.add.at(buf,idx,x*g)
    else: x=x[:max(0,len(buf)-i)]; buf[i:i+len(x)]+=x*g
def taiko(f=68,d=1.1,hard=1.0):
    t=T(d); fr=f*(1+1.5*np.exp(-t*38)); ph=2*np.pi*np.cumsum(fr)/SR; b=np.sin(ph)*np.exp(-t*4.6)+.45*np.sin(ph*1.59)*np.exp(-t*9)+.25*np.sin(ph*2.3)*np.exp(-t*14)
    n=filt(rng.standard_normal(len(t)),250,2600)*np.exp(-t*55)*2.2*hard; return np.tanh((b+n*.35)*1.5)*np.minimum(1,t*900)
def boom(d=4.5):
    """diepe klap; de boventonen zorgen dat hij ook uit een telefoon komt"""
    t=T(d); fr=40+120*np.exp(-t*16); ph=2*np.pi*np.cumsum(fr)/SR; s=np.sin(ph)*np.exp(-t*1.25); s=.75*np.tanh(s*2.6)+.25*s
    n=filt(rng.standard_normal(len(t)),60,1800)*np.exp(-t*9); k=filt(rng.standard_normal(len(t)),1500,9000)*np.exp(-t*60)
    return (s+n*.9+k*.5)*np.minimum(1,t*1500)
def master(x,peak=.89,drive=1.0):
    x=x-x.mean(0); x=x/np.abs(x).max()*drive; x=np.tanh(x*1.15)/np.tanh(1.15*max(1,drive)); return x/np.abs(x).max()*peak
def save(name,x,br):
    p=os.path.join(WAV,name+'.wav'); w=wave.open(p,'wb'); w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((np.clip(x,-1,1)*32767).astype('<i2').tobytes()); w.close()
    subprocess.run(['ffmpeg','-v','error','-y','-i',p,'-codec:a','libmp3lame','-b:a',br,'-map_metadata','-1',os.path.join(OUT,name+'.mp3')],check=True)
fade=lambda x,a,b:x*np.minimum(1,np.minimum(np.arange(len(x))/max(1,a*SR),(len(x)-1-np.arange(len(x)))/max(1,b*SR)))[:,None]
HALL=ir(3.4); ROOM=ir(1.5,6000)
D=38 # D2

BEAT=.6; HALF=BEAT/2; TWF=(62,69,78)
def koper(nt,d,helder=1.0):
    """warm koper: zachte inzet, zingende toon"""
    t=T(d+.45); e=np.minimum(1,t/.045)*np.minimum(1,(d+.45-t)/.45)*(.72+.28*np.exp(-t*3)); c=(700+2300*e)*helder
    return (ens(hz(nt),t,c,5,6)+.55*ens(hz(nt-12),t,c*.7,4,6)+.25*ens(hz(nt+12),t,c,3,5))*e[:,None]
def bel(nt,d=2.6):
    s=T(d); f=hz(nt); return sum(np.sin(2*np.pi*f*h*(1+.0004*h*h)*s)*np.exp(-s*(1.4+.9*h))/h**1.4 for h in range(1,8) if f*h<15000)*np.minimum(1,s*300)
def klap(d=.28):
    s=T(d); n=filt(rng.standard_normal((len(s),2)),900,7000); return n*(np.exp(-s*26)+.6*np.exp(-((s-.012)/.004)**2)+.5*np.exp(-((s-.024)/.004)**2))[:,None]
def kick(d=.5):
    s=T(d); return np.tanh(np.sin(2*np.pi*np.cumsum(52+110*np.exp(-s*32))/SR)*np.exp(-s*8)*1.8)*np.minimum(1,s*900)

# ---- aanloop: drie heldere tonen omhoog als de kaarsen landen (0,40 / 0,57 / 0,74 s), strijkers en glinstering zwellen aan
d=1.25; t=T(d); u=t/d; b=np.zeros((len(t),2)); n=rng.standard_normal((len(t),2))
b+=filt(n,2500,9000)*(u**3*.13)[:,None]
for nt,g in((50,.8),(57,.8),(62,.7),(66,.6),(69,.5)): b+=ens(hz(nt),t,500+3200*u**2,5,8)*(u**1.8*g*.5)[:,None]
for i,(at,nt) in enumerate(((.40,62),(.57,66),(.74,69))): add(b,pan(bel(nt+12,.9),[-.5,0,.5][i]),at,.42); add(b,koper(nt,.12),at,.30); add(b,taiko(92+i*14,.4,.8),at,.28)
for i in range(4): add(b,klap(.12),.95+i*.075,.08+.05*i)
b*=np.where(u>.985,np.maximum(0,1-(u-.985)/.015),1)[:,None]; save('rise',fade(master(rev(b,ROOM,.25)[:len(t)],.62),.01,.004),'128k')

# ---- de klap plus het TWF-deuntje: T op 0, W op 0,3 en F op 0,6 s, met een warm D-groot akkoord eronder
d=6.0; t=T(d); b=np.zeros((len(t),2)); add(b,boom(3),0,.34); add(b,taiko(78,1.2,1.2),0,.45); add(b,taiko(147,.8,1.2),.01,.30); add(b,klap(),0,.35)
add(b,taiko(110,.7),HALF,.3); add(b,taiko(78,1.2,1.2),2*HALF,.42); add(b,klap(),2*HALF,.4); add(b,boom(2),2*HALF,.16)
for i,nt in enumerate(TWF): add(b,koper(nt,[.26,.26,2.6][i],1.25),i*HALF,[.95,1.0,1.15][i]); add(b,pan(bel(nt+12,3),[-.3,.3,0][i]),i*HALF,.22)
for nt,g in((38,.7),(50,.8),(57,.7),(62,.6),(66,.6)): add(b,koper(nt,.5),0,g*.42)
for nt,g in((38,.7),(50,.8),(57,.7),(62,.6),(66,.7),(69,.6),(74,.45)): add(b,koper(nt,2.4),2*HALF,g*.42)
b*=np.minimum(1,np.exp(-(t-2.2)*.9))[:,None]
b+=filt(rng.standard_normal((len(t),2)),4000,13000)*((np.exp(-t*2.4)*.05+np.where(t>.6,np.exp(-np.maximum(0,t-.6)*1.6)*.09,0)))[:,None]
for i,nt in enumerate((74,78,81,86,90)): add(b,pan(bel(nt+12,2.5),[-.7,.7,-.35,.35,0][i]),.72+i*.07,.05)
save('hit',fade(master(rev(b,HALL,.36),.93,1.35),.0005,1.2),'144k')

# ---- logo vliegt weg: licht suizen, top na 0,5 s
d=1.0; t=T(d); e=np.exp(-((t-.5)/.17)**2); a=filt(rng.standard_normal(len(t)),700,2600); c=filt(rng.standard_normal(len(t)),2500,9000); p=np.clip((t-.5)*3,-1,1); an=(p+1)*np.pi/4
b=np.stack([np.cos(an),np.sin(an)],1)*((a*.7+c*.6)*e)[:,None]; save('whoosh',fade(master(rev(b,ROOM,.3)[:len(t)],.42),.02,.1),'112k')

# ---- nieuwe kaart: ronde klap met een open D-A en een belletje, past boven elk akkoord
d=3.2; t=T(d); b=np.zeros((len(t),2)); add(b,boom(1.8),0,.30); add(b,taiko(84,1.0,1.1),0,.5); add(b,taiko(147,.7),.01,.28); add(b,klap(),0,.32)
for nt,g in((50,.8),(57,.7),(62,.8),(69,.6)): add(b,koper(nt,.35),0,g*.5)
for i,nt in enumerate((74,81,86)): add(b,pan(bel(nt,2.4),[-.4,.4,0][i]),.02+i*.05,.20)
b+=filt(rng.standard_normal((len(t),2)),5000,13000)*(np.exp(-t*4)*.05)[:,None]; save('card',fade(master(rev(b,HALL,.28),.8,1.15),.0005,.7),'128k')

# ---- het bed: 8 maten in D-groot, D A Bm G / D A G A
bar=4*BEAT; N=int(round(8*bar*SR)); A=np.zeros((N,2)); B=np.zeros((N,2)); beat=BEAT
AK=dict(D=(38,(50,57,62,66)),A=(33,(52,57,61,64)),Bm=(35,(50,54,59,66)),G=(43,(50,55,59,62)))
for m,ch in enumerate(('D','A','Bm','G','D','A','G','A')):
    r,ns=AK[ch]; d=bar+.5; t=T(d); env=np.minimum(1,t/.35)*np.minimum(1,(d-t)/.5)
    for nt in ns: add(A,ens(hz(nt),t,1100,6,8)*env[:,None],m*bar,.22,True); add(B,ens(hz(nt+12),t,2600,5,8)*env[:,None],m*bar,.10,True)
    s=(np.sin(2*np.pi*hz(r)*t)+.6*np.sin(4*np.pi*hz(r)*t)+.3*np.sin(6*np.pi*hz(r)*t))*env; add(A,s,m*bar,.20,True)
    for k,j in enumerate((0,1,2,3,2,1,2,3)): add(A,pan(bel(ns[j]+12,1.6),[-.4,-.15,.15,.4][j]),(m*4+k/2)*beat,.12 if k%4 else .17,True)
    for k in range(8):
        s=T(.34); nt=[ns[0],ns[2],ns[3],ns[2],ns[1],ns[2],ns[3],ns[2]][k]+12; add(B,ens(hz(nt),s,3200*np.exp(-s*7)+600,4,7)*(np.minimum(1,s*180)*np.exp(-s*9))[:,None],(m*4+k/2)*beat,.5 if k%2==0 else .34,True)
        s=T(.32); add(B,ens(hz(r+12),s,1200*np.exp(-s*8)+300,3,6)*(np.minimum(1,s*150)*np.exp(-s*8))[:,None],(m*4+k/2)*beat,.42,True)
    for k in range(4): add(B,kick(),(m*4+k)*beat,.62 if k%2==0 else .42,True)
    for k in(1,3): add(B,klap(),(m*4+k)*beat,.34,True)
    for k in range(8): add(B,pan(filt(rng.standard_normal(int(.07*SR)),6500,14000)*np.exp(-T(.07)*60),.35*(-1)**k),(m*4+k/2)*beat,.12 if k%2 else .06,True)
    if m in(3,7):
        for k in range(4): add(B,taiko(92+k*14,.5,1),(m*4+3+k/4)*beat,.22+.07*k,True)
# het deuntje: (tel, lengte in tellen, noot). Maat 1 en 5 zijn letterlijk T - W - F
LIED=((0,.5,62),(.5,.5,69),(1,3,78),(4,1.5,76),(5.5,.5,73),(6,2,69),(8,.5,62),(8.5,.5,69),(9,3,78),(12,1.5,79),(13.5,.5,78),(14,2,74),
      (16,.5,62),(16.5,.5,69),(17,3,78),(20,1.5,81),(21.5,.5,78),(22,2,76),(24,1.5,79),(25.5,.5,78),(26,2,74),(28,3.5,76))
for at,ln,nt in LIED: add(A,pan(bel(nt,2.4),.1),at*beat,.30,True); add(A,pan(bel(nt+12,1.8),-.1),at*beat,.09,True); add(B,koper(nt,ln*beat-.04,1.1),at*beat,.62,True)
A=filt(rev(A,HALL,.38,True),45); B=filt(rev(B,HALL,.22,True),45)
# begin en eind lopen door, zodat de herhaling geen tik of gat geeft (de app herhaalt van 0,5 s tot 0,5 s + 19,2 s)
P=int(.5*SR)
for nm,x,pk in(('bed-a',A,.7),('bed-b',B,.85)): x=master(x,pk,1.1); save(nm,np.concatenate([x[-P:],x,x[:P]]),'128k')
print('klaar')
