import sys,json
d=sys.argv[1]; out=[]
def p(f,a,b,title,why):
    s=open(f"{d}/{f}").read(); assert s.count(a)==1,(f,a,s.count(a)); line=s[:s.index(a)].count("\n")+1; s=s.replace(a,b); open(f"{d}/{f}","w").write(s)
    out.append(dict(file=f,mark=b.strip().split("\n")[0].strip(),title=title,why=why))
p("cron.ts","? days.has(t.getDate()) || weekdays.has(t.getDay())","? days.has(t.getDate()) && weekdays.has(t.getDay())","nextCronRuns: both day fields restricted","must fire on either, fires only on both")
p("cron.ts","for (let at = start; at < end; at +=","for (let at = start; at <= end; at +=","parseWindow: end of the window","the end must not be in it")
p("think-tags.ts","const maxLen = Math.min(s.length, tag.length - 1);","const maxLen = Math.min(s.length, tag.length - 2);","partial tag without its last character","'</think' + '>' is not recognised")
p("think-tags.ts","""        this.mode = "text";
        this.trimNextText = true;
      }""","""        this.mode = "text";
      }
      this.trimNextText = true;""","stray close tag","arms the trim although it must leave the state alone")
p("sse.ts","        value = value.slice(1);","        value = value.trimStart();","more than one space after the colon","only one space may go")
p("sse.ts","""    this.curEvent = undefined;
    this.curData = [];
    this.curHasField = false;""","""    this.curData = [];
    this.curHasField = false;""","event name of the last record","leaks into the next record without event:")
p("edit-patch.ts","+${range(start + shift, added.length + around)}","+${range(start, added.length + around)}","second hunk: new line number","ignores what earlier hunks added")
p("edit-patch.ts","return found.length === 1 ? {","return found.length >= 1 ? {","looseMatch: several places","must name lines only when it is one place")
p("args.ts","""      if (next !== undefined && !next.startsWith("--")) {
        values.push(next);""","""      if (next && !next.startsWith("--")) {
        values.push(next);""","optionValues: empty value","--name \"\" must be kept")
p("args.ts","const equals = argument.indexOf(\"=\");","const equals = argument.lastIndexOf(\"=\");","flagNameOf: value with =","--a=b=c gives the name --a=b")
p("pagerank.ts","damping * (inbound + danglingMass * restartI)","damping * (inbound + danglingMass / n)","dangling mass","must go by the restart vector, goes to all equally")
p("pagerank.ts","delta += Math.abs((next[i] ?? 0) - (rank[i] ?? 0));","delta += (next[i] ?? 0) - (rank[i] ?? 0);","stop condition","differences cancel out, stops after one round")
s=[dict(x,line=next(i+1 for i,l in enumerate(open(f"{d}/{x['file']}")) if x['mark'] in l)) for x in out if x['file'] not in('sse.ts',) or 'trimStart' in x['mark']]
for x in out:
    if x not in [{k:y[k] for k in x} for y in s]: x['line']=next(i+1 for i,l in enumerate(open(f"{d}/sse.ts")) if 'private resetCurrent' in l); s.append(x)
json.dump(s,open(sys.argv[2],"w"),indent=1); print(len(s),[ (x['file'],x['line']) for x in s])
