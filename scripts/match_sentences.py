import re,difflib,bisect

def match_sentences(sentences:list[str],words:list[dict])->tuple[list[dict],dict]:
    def tok(s):return re.findall(r"\w+",str(s).lower())
    book=[];spans=[]
    for s in sentences:
        a=len(book);book+=tok(s);spans.append((a,len(book)))
    asr=[];times=[]
    for w in words:
        ts=tok(w.get("word",""))
        try:st=float(w.get("start",0.0));en=float(w.get("end",st))
        except:st=0.0;en=st
        if en<st:en=st
        for t in ts:asr.append(t);times.append((st,en))
    n=len(book);S=[None]*n;E=[None]*n
    sm=difflib.SequenceMatcher(None,book,asr,autojunk=False)
    matched=set()
    for a,b,k in sm.get_matching_blocks():
        for d in range(k):
            i=a+d;j=b+d;matched.add(i);S[i]=times[j][0];E[i]=times[j][1]
    def fill(v,default=0.0):
        known=[(i,x) for i,x in enumerate(v) if x is not None]
        if not known:return [default]*n
        ds=[]
        for (i,x),(j,y) in zip(known,known[1:]):
            if j>i and y>=x:ds.append((y-x)/(j-i))
        avg=sum(ds)/len(ds) if ds else 0.3
        out=v[:];idx=[i for i,x in known]
        for i in range(n):
            if out[i] is not None:continue
            p=bisect.bisect_left(idx,i)
            if p and p<len(idx):
                (i1,x),(i2,y)=known[p-1],known[p]
                r=(i-i1)/(i2-i1);out[i]=x+r*(y-x)
            elif p:
                i1,x=known[p-1];out[i]=x+(i-i1)*avg
            elif p<len(idx):
                i2,y=known[p];out[i]=y-(i2-i)*avg
            else:out[i]=default
        return out
    S=fill(S);E=fill(E)
    for i in range(n):
        if i:S[i]=max(S[i],E[i-1])
        E[i]=max(E[i],S[i])
    last=E[-1] if n else 0.0;out=[];prev=0.0;ms=0;mt=0
    for text,(a,b) in zip(sentences,spans):
        m=sum(1 for i in range(a,b) if i in matched);mt+=m
        if m:ms+=1
        start=S[a] if a<n else last;end=E[b-1] if b>a else start
        if start<prev:start=prev
        if end<start:end=start
        prev=end
        conf=m/(b-a) if b>a else 0.0
        out.append({"text":text,"start":float(start),"end":float(end),
                    "source":"book","confidence":float(conf)})
    total=len(book)
    stats={"sentences":len(sentences),"matched":ms,
           "coverage":(mt/total if total else 0.0)}
    return out,stats

if __name__=="__main__":
    s=["Hello, world!","This is a test."]
    w=[{"word":"hello","start":0,"end":.5},
       {"word":"world","start":.6,"end":1},
       {"word":"this","start":1.2,"end":1.4},
       {"word":"is","start":1.5,"end":1.6},
       {"word":"a","start":1.7,"end":1.8},
       {"word":"test","start":1.9,"end":2.3}]
    o,st=match_sentences(s,w)
    assert len(o)==2 and o[0]["source"]=="book"
    assert o[0]["start"]<=o[0]["end"]<=o[1]["start"]<=o[1]["end"]
    assert st["sentences"]==2 and 0<=st["coverage"]<=1
