#!/usr/bin/env python3
"""Maakt de soundtrack van de animaties op volledig scherm (map snd/). Alles is hier zelf berekend: geen samples, geen rechten van anderen.
Nodig: numpy en ffmpeg. Gebruik: python3 scripts/maak-muziek.py
  rise  1,25 s aanloop met drie trommels (kaarsen van het logo), hit = de klap als het logo af is, whoosh = logo vliegt weg
  card  klap bij een nieuwe kaart, bed-a / bed-b = twee lagen van 21,33 s die samen lopen (a rustig, b met trommels, strijkers en hoorns)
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

# ---- aanloop: stijgende ruis en strijkers, drie trommels als de kaarsen landen (0,40 / 0,57 / 0,74 s), stilte vlak voor de klap
d=1.25; t=T(d); u=t/d; b=np.zeros((len(t),2)); n=rng.standard_normal((len(t),2)); parts=[filt(n,lo,hi) for lo,hi in((200,700),(600,2200),(1800,7500))]
b+=parts[0]*(u**1.5*.30)[:,None]+parts[1]*(u**2.6*.34)[:,None]+parts[2]*(u**4*.36)[:,None]
for nt,g in((D,1),(D+12,.8),(D+19,.6),(D+24,.5)): b+=ens(hz(nt)*2**(-(1-u)**2*.35),t,300+3800*u**2,5,14)*(u**2*g*.55)[:,None]
for i,(at,f) in enumerate(((.40,62),(.57,73),(.74,82))): add(b,taiko(f,.7),at,.62+.1*i); add(b,pan(saw(hz(D+12+[0,7,12][i]),T(.45),900)*np.exp(-T(.45)*7),[-.5,.5,0][i]),at,.5)
b*=np.where(u>.965,np.maximum(0,1-(u-.965)/.03),1)[:,None]; save('rise',fade(master(rev(b,ROOM,.25)[:len(t)],.72),.01,.004),'128k')

# ---- de klap: sub, koper op D en A, koor van belletjes erboven, lange zaal
d=6.0; t=T(d); b=np.zeros((len(t),2)); add(b,boom(5),0,.5); add(b,taiko(62,1.6,1.6),0,.6); add(b,taiko(118,1.0,1.6),.012,.5); add(b,taiko(182,.7,1.4),.02,.32)
cut=350+3600*np.exp(-t*2.2)*np.minimum(1,t*22); env=np.minimum(1,t*45)*np.exp(-t*.95)
for nt,g in((D-12,.8),(D,1),(D+7,.75),(D+12,.7),(D+19,.45),(D+26,.32)): b+=np.tanh(ens(hz(nt),t,cut,7,13)*3)*(env*g*.62)[:,None]
b+=filt(rng.standard_normal((len(t),2)),3500,12000)*(np.exp(-t*1.7)*.16*np.minimum(1,t*200))[:,None]
for i,nt in enumerate((74,81,86,88,93)): s=T(4); add(b,pan((np.sin(2*np.pi*hz(nt)*s)+.35*np.sin(2*np.pi*hz(nt)*2.01*s)*np.exp(-s*3))*np.exp(-s*1.3)*np.minimum(1,s*60),[-.7,.7,-.35,.35,0][i]),.05+i*.055,.055)
save('hit',fade(master(rev(b,HALL,.5),.93,1.5),.0005,1.2),'144k')

# ---- logo vliegt weg: voorbij suizen, top na 0,5 s
d=1.0; t=T(d); e=np.exp(-((t-.5)/.17)**2); b=np.zeros((len(t),2)); a=filt(rng.standard_normal(len(t)),300,1400); c=filt(rng.standard_normal(len(t)),1200,6500); p=np.clip((t-.5)*3,-1,1); an=(p+1)*np.pi/4
b=np.stack([np.cos(an),np.sin(an)],1)*((a*.9+c*.5)*e)[:,None]; save('whoosh',fade(master(rev(b,ROOM,.3)[:len(t)],.55),.02,.1),'112k')

# ---- nieuwe kaart: kortere klap met een omgekeerde aanzet
d=3.2; t=T(d); b=np.zeros((len(t),2)); add(b,boom(2.6),0,.42); add(b,taiko(66,1.3,1.4),0,.6); add(b,taiko(124,.9,1.4),.01,.5); add(b,taiko(96,.8),.167,.25)
env=np.minimum(1,t*60)*np.exp(-t*2.1); cut=300+2600*np.exp(-t*4)
for nt,g in((D,1),(D+7,.5),(D+12,.9),(D+19,.6)): b+=np.tanh(ens(hz(nt),t,cut,6,12)*2.6)*(env*g*.5)[:,None]
b+=filt(rng.standard_normal((len(t),2)),4000,12000)*(np.exp(-t*3.5)*.10)[:,None]; save('card',fade(master(rev(b,HALL,.38),.85,1.2),.0005,.7),'128k')

# ---- het bed: 90 slagen per minuut, 8 maten, d-klein: Dm Dm Bb Bb F F C C
beat=60/90; bar=4*beat; N=int(round(8*bar*SR)); A=np.zeros((N,2)); B=np.zeros((N,2))
CH=[(38,(50,57,62,65)),(34,(50,58,62,65)),(41,(53,57,60,65)),(36,(52,55,60,64))]
for i,(r,ns) in enumerate(CH):
    d=2*bar+1.4; t=T(d); env=np.minimum(1,t/1.1)*np.minimum(1,(d-t)/1.4); sw=700+500*np.sin(np.pi*np.clip(t/d,0,1))
    for nt in ns: add(A,ens(hz(nt),t,sw,6,9)*env[:,None],i*2*bar,.30,True); add(B,ens(hz(nt+12),t,1500+900*np.sin(np.pi*t/d),5,10)*env[:,None],i*2*bar,.10,True)
    s=(np.sin(2*np.pi*hz(r)*t)+.5*np.sin(2*np.pi*hz(r)*2*t)+.22*np.sin(2*np.pi*hz(r)*3*t))*env; add(A,s,i*2*bar,.34,True)
    # rustige piano-achtige noten
    for k,j in enumerate((0,2,1,3,2,1,3,2)): s=T(2.6); f=hz(ns[j]+12); x=sum(np.sin(2*np.pi*f*h*(1+.0004*h*h)*s)*np.exp(-s*(1.5+.9*h))/h**1.3 for h in range(1,8))*np.minimum(1,s*250); add(A,pan(x,[-.4,.4,-.15,.15][j]),i*2*bar+k*beat,.17 if k%4 else .23,True)
    # strijkers: gejaagde achtsten
    for k in range(16):
        nt=[ns[0],ns[2],ns[1],ns[2],ns[3],ns[2],ns[1],ns[2]][k%8]; s=T(.42); x=ens(hz(nt+(12 if i in(0,1,2,3) and k%8==4 else 0)),s,2600*np.exp(-s*6)+500,4,8)*(np.minimum(1,s*180)*np.exp(-s*9))[:,None]; add(B,x,i*2*bar+k*beat/2,(.62 if k%4==0 else .42),True)
        s=T(.36); add(B,ens(hz(r+12),s,1100*np.exp(-s*8)+250,3,7)*(np.minimum(1,s*150)*np.exp(-s*10))[:,None],i*2*bar+k*beat/2,.5 if k%2==0 else .3,True)
# hoorns: brede melodie
for at,ln,nt in((0,6,57),(6,2,60),(8,4,58),(12,4,62),(16,5,60),(21,3,57),(24,4,55),(28,4,64)):
    d=ln*beat+.5; t=T(d); vib=1+.0025*np.sin(2*np.pi*5*t)*np.minimum(1,t/1.2); env=np.minimum(1,t/.18)*np.minimum(1,(d-t)/.5)*(.75+.25*np.minimum(1,t/1.5)); add(B,(ens(hz(nt),t*1.0,500+1500*env,4,6)+.6*ens(hz(nt+12),t,600+1200*env,3,6))*env[:,None],at*beat,.42,True)
# trommels
for m in range(8):
    for at,g,f in((0,1,58),(1.5,.55,70),(2,.75,62),(3,.5,70),(3.5,.62,78)): add(B,taiko(f,1.0,1.1),(m*4+at)*beat,g*.62,True)
    for k in range(16): add(B,pan(filt(rng.standard_normal(int(.09*SR)),5500,13000)*np.exp(-T(.09)*55),.35*(-1)**k),(m*4+k/4)*beat,(.16 if k%4==2 else .07),True)
    add(A,taiko(50,1.2,.4),m*bar,.30,True); add(A,taiko(50,1.0,.3),m*bar+.28,.16,True)
for k in range(8): add(B,taiko(66+k*5,.7,1.2),(7*4+2+k/4)*beat,.22+.06*k,True)
A=filt(rev(A,HALL,.55,True),45); B=filt(rev(B,HALL,.34,True),50)
# begin en eind lopen door, zodat de herhaling geen tik of gat geeft (de app herhaalt van 0,5 s tot 0,5 s + 21,333 s)
P=int(.5*SR)
for nm,x,pk in(('bed-a',A,.7),('bed-b',B,.85)): x=master(x,pk,1.1); save(nm,np.concatenate([x[-P:],x,x[:P]]),'128k')
print('klaar')
