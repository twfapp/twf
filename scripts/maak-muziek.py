#!/usr/bin/env python3
"""Maakt de soundtrack van de animaties op volledig scherm (map snd/). Alles is hier zelf berekend: geen samples, geen rechten van anderen.
Nodig: numpy en ffmpeg. Gebruik: python3 scripts/maak-muziek.py
  rise  1,25 s aanloop met drie trommels (kaarsen van het logo), hit = de klap als het logo af is, whoosh = logo vliegt weg
  card  korte klap bij een nieuwe kaart, bed-a / bed-b = twee lagen van 21,33 s die samen lopen (a rustig, b met trommels, strijkers en koper)
Het TWF-motief: drie zware lage noten, D - A - D, één per letter (T, W, F). Zit in hit, bed-a en bed-b. 90 slagen per minuut.
Wens van Floris: groots en stoer. v14.21 (d-klein, glijtonen, hartslag) was "een soort horror movie", v14.23 (D-groot, belletjes, klappen) was
"meer kinderachtig". Dus: open kwinten, laag koper, grote trommels, lange strijkers; geen belletjes, handgeklap, glijtonen of hartslag.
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

BEAT=60/90; HALF=BEAT/2; TWF=(50,57,62)
def koper(nt,d,helder=1.0,n=6,uit=.5):
    """diep koper: een hele groep, met de octaaf eronder en gloed die opengaat"""
    t=T(d+uit); e=np.minimum(1,t/min(.06,uit/2))*np.minimum(1,(d+uit-t)/uit)*(.75+.25*np.exp(-t*2.5)); c=(380+1900*e*np.minimum(1,t/.12))*helder
    x=np.tanh((ens(hz(nt),t,c,n,8)+.7*ens(hz(nt-12),t,c*.8,n-1,7))*1.5); return x*e[:,None]
def strijk(nt,d,cut=1500,inz=.3,uit=.8):
    t=T(d+uit); e=np.minimum(1,t/inz)*np.minimum(1,(d+uit-t)/uit); return ens(hz(nt),t,cut*(.7+.3*e),6,10)*e[:,None]
def piano(nt,d=3.0):
    s=T(d); f=hz(nt); return sum(np.sin(2*np.pi*f*h*(1+.0004*h*h)*s)*np.exp(-s*(1.1+.7*h))/h**1.5 for h in range(1,7))*np.minimum(1,s*160)

# ---- aanloop: drie zware trommels als de kaarsen landen (0,40 / 0,57 / 0,74 s), strijkers op een open kwint zwellen aan zonder te glijden
d=1.25; t=T(d); u=t/d; b=np.zeros((len(t),2)); n=rng.standard_normal((len(t),2))
b+=filt(n,700,3000)*(u**2.4*.20)[:,None]+filt(n,3000,9000)*(u**4*.16)[:,None]
for nt,g in((38,.7),(50,1),(57,.8),(62,.6)): b+=ens(hz(nt),t,350+2600*u**2,6,8)*(u**2*g*.55)[:,None]
for i,(at,f) in enumerate(((.40,66),(.57,74),(.74,84))): add(b,taiko(f,.7,1.1),at,.55+.12*i); add(b,taiko(f*2,.4,1.1),at+.004,.22)
b*=np.where(u>.975,np.maximum(0,1-(u-.975)/.022),1)[:,None]; save('rise',fade(master(rev(b,ROOM,.25)[:len(t)],.68),.01,.004),'128k')

# ---- de klap plus het TWF-motief: T op 0, W op 0,33 en F op 0,67 s, elke noot met een trommelslag; op de F gaat alles open
d=6.0; t=T(d); b=np.zeros((len(t),2)); add(b,boom(4)*np.minimum(1,np.exp(-(T(4)-.22)*9)),0,.42); 
for i,(at,g) in enumerate(((0,.85),(HALF,.6),(2*HALF,1.0))): add(b,taiko(64+i*6,[.5,.5,1.4][i],1.5),at,.5*g); add(b,taiko([128,110,147][i],[.35,.35,.9][i],1.4),at+.01,.36*g); add(b,taiko(190,.5,1.3),at+.018,.2*g)
add(b,boom(3.5),2*HALF,.34)
for i,nt in enumerate(TWF): u=[.08,.08,.8][i]; add(b,koper(nt,[.25,.27,3.0][i],1.35,7,u),i*HALF,[1.1,1.9,1.5][i]); add(b,strijk(nt+12,[.25,.27,2.8][i],2400,.03,u),i*HALF,[.5,.9,.6][i])
for nt,g in((38,.9),(45,.5),(50,.8),(57,.7)): add(b,koper(nt,2.8,1.15,7),2*HALF,g*.5)
for nt,g in((69,.5),(74,.45),(81,.18)): add(b,strijk(nt,2.8,2600,.12),2*HALF,g*.55)
b*=np.minimum(1,np.exp(-(t-2.0)*.95))[:,None]
b+=filt(rng.standard_normal((len(t),2)),3500,11000)*(np.exp(-t*3)*.06+np.where(t>2*HALF,np.exp(-np.maximum(0,t-2*HALF)*1.7)*.10,0))[:,None]
save('hit',fade(master(rev(b,HALL,.45),.93,1.45),.0005,1.2),'144k')

# ---- logo vliegt weg: voorbij suizen, top na 0,5 s
d=1.0; t=T(d); e=np.exp(-((t-.5)/.17)**2); a=filt(rng.standard_normal(len(t)),300,1400); c=filt(rng.standard_normal(len(t)),1200,6500); p=np.clip((t-.5)*3,-1,1); an=(p+1)*np.pi/4
b=np.stack([np.cos(an),np.sin(an)],1)*((a*.9+c*.5)*e)[:,None]; save('whoosh',fade(master(rev(b,ROOM,.3)[:len(t)],.5),.02,.1),'112k')

# ---- nieuwe kaart: trommel en koper op een open kwint, past boven elk akkoord
d=3.2; t=T(d); b=np.zeros((len(t),2)); add(b,boom(2.4),0,.38); add(b,taiko(68,1.3,1.4),0,.6); add(b,taiko(130,.9,1.4),.01,.46); add(b,taiko(190,.5,1.2),.018,.18)
for nt,g in((38,.7),(50,1),(57,.7),(62,.5)): add(b,koper(nt,.55,1.05),0,g*.55)
b+=filt(rng.standard_normal((len(t),2)),4000,12000)*(np.exp(-t*4)*.07)[:,None]; save('card',fade(master(rev(b,HALL,.36),.85,1.2),.0005,.7),'128k')

# ---- het bed: 8 maten, D (open) - F - C - G, twee maten per akkoord: groots en hoopvol, niet mineur en niet zoet
beat=BEAT; bar=4*beat; N=int(round(8*bar*SR)); A=np.zeros((N,2)); B=np.zeros((N,2))
CH=[(38,(50,57,62,69)),(41,(53,57,60,69)),(36,(52,55,60,67)),(43,(50,55,59,67))]
for i,(r,ns) in enumerate(CH):
    o=i*2*bar; L=2*bar
    for nt in ns: add(A,strijk(nt,L,1000,.7),o,.27,True); add(B,strijk(nt+12,L,1900,.5),o,.11,True)
    add(A,strijk(r+12,L,600,.5),o,.30,True); d=L+.6; t=T(d); s=(np.sin(2*np.pi*hz(r)*t)+.6*np.sin(4*np.pi*hz(r)*t)+.35*np.sin(6*np.pi*hz(r)*t))*np.minimum(1,t/.4)*np.minimum(1,(d-t)/.6); add(A,s,o,.17,True)
    for k,j in enumerate((0,1,2,1,3,2,1,2)): add(A,pan(piano(ns[j]),[-.35,-.1,.15,.35][j]),o+k*beat,.30 if k%4==0 else .20,True)
    # strijkers in achtsten: vaart, laag gehouden
    for k in range(16):
        nt=(ns[0],ns[0],ns[1],ns[0],ns[2],ns[0],ns[1],ns[0])[k%8]; s=T(.42); add(B,ens(hz(nt),s,2300*np.exp(-s*6)+500,5,8)*(np.minimum(1,s*150)*np.exp(-s*7))[:,None],o+k*beat/2,.62 if k%4==0 else .42,True)
        s=T(.40); add(B,ens(hz(r+12),s,1000*np.exp(-s*7)+260,4,7)*(np.minimum(1,s*130)*np.exp(-s*8))[:,None],o+k*beat/2,.46 if k%2==0 else .28,True)
# koper: eerst letterlijk T - W - F, daarna een brede lijn; bed-a speelt hetzelfde motief zacht op piano
LIED=((0,.5,50),(.5,.5,57),(1,5,62),(6,2,60),(8,4,57),(12,2,60),(14,2,65),(16,5,64),(21,3,60),(24,4,59),(28,4,62))
for at,ln,nt in LIED: add(B,koper(nt,ln*beat-.05,.95),at*beat,.62,True); add(A,piano(nt,3.4),at*beat,.34,True)
# grote trommels, met ruimte ertussen
for m in range(8):
    for at,g,f in((0,1,60),(1.5,.5,74),(2,.8,64),(3.5,.55,80)): add(B,taiko(f,1.1,1.2),(m*4+at)*beat,g*.66,True); add(B,taiko(f*2,.5,1.1),(m*4+at)*beat+.006,g*.2,True)
    if m%4==3:
        for k in range(4): add(B,taiko(72+k*8,.6,1.2),(m*4+3+k/4)*beat,.26+.09*k,True)
    if m%2==0: x=filt(rng.standard_normal((int(1.8*SR),2)),3500,11000)*np.exp(-T(1.8)*2.4)[:,None]; add(B,x,m*bar,.09,True)
A=filt(rev(A,HALL,.45,True),45); B=filt(rev(B,HALL,.30,True),45)
# begin en eind lopen door, zodat de herhaling geen tik of gat geeft (de app herhaalt van 0,5 s tot 0,5 s + 21,333 s)
P=int(.5*SR)
for nm,x,pk in(('bed-a',A,.7),('bed-b',B,.85)): x=master(x,pk,1.1); save(nm,np.concatenate([x[-P:],x,x[:P]]),'128k')
print('klaar')
