// Native-only path measurement for the fixed independent assertion harness.
// The compiler parser runs in a separate read-only sandbox. It returns only
// UTF-16 ranges of expressions around trusted tokens, never Java edits.
import {randomBytes} from 'node:crypto'
import {writeFile} from 'node:fs/promises'
import path from 'node:path'
import {digest} from '../tracker/project.mjs'

const bad=()=>{throw Error('无法核对隔离测试的执行路径。')}
const create={flag:'wx',mode:0o600}
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
const mapper=String.raw`
import java.nio.file.*;
import java.util.*;
import javax.tools.*;
import com.sun.source.tree.*;
import com.sun.source.util.*;

final class PathMapper extends TreeScanner<Void, Void> {
  final CompilationUnitTree unit;
  final SourcePositions positions;
  final String code;
  String fn;
  final List<Site> sites;

  record Site(String index, int at, String token, String method) {}
  PathMapper(CompilationUnitTree tree, SourcePositions p, String text, List<Site> input) {
    unit=tree; positions=p; code=text; sites=input;
  }
  int begin(Tree node) { return Math.toIntExact(positions.getStartPosition(unit,node)); }
  int end(Tree node) { return Math.toIntExact(positions.getEndPosition(unit,node)); }

  void map(Tree expr, int left, int right, String token, boolean condition) {
    int a=begin(expr), b=end(expr);
    if(a<0 || left<a || right>b || b>code.length() || right-left>128 || right<=left) return;
    String slice=code.substring(left,right);
    if (!slice.strip().equals(token)) return;
    int point=left+slice.indexOf(token);
    for (Site s:sites) if(s.at()==point && s.token().equals(token) && s.method().equals(fn))
      System.out.println(s.index()+" "+a+" "+b+(condition?" B":" V"));
  }
  // Only top-level method bodies, never annotations, nested classes or lambdas.
  public Void visitClass(ClassTree node, Void x) { return null; }
  public Void visitLambdaExpression(LambdaExpressionTree node, Void x) { return null; }
  public Void visitBinary(BinaryTree node, Void x) {
    String token=switch(node.getKind()) {
      case GREATER_THAN -> ">";
      case GREATER_THAN_EQUAL -> ">=";
      case LESS_THAN -> "<";
      case LESS_THAN_EQUAL -> "<=";
      case CONDITIONAL_AND -> "&&";
      case CONDITIONAL_OR -> "||";
      case EQUAL_TO -> "==";
      case NOT_EQUAL_TO -> "!=";
      case PLUS -> "+";
      case MINUS -> "-";
      case DIVIDE -> "/";
      case MULTIPLY -> "*";
      default -> "";
    };
    if (!token.isEmpty()) map(node,end(node.getLeftOperand()),begin(node.getRightOperand()),
      token,!"+-*/".contains(token));
    return super.visitBinary(node,x);
  }
  public Void visitUnary(UnaryTree node, Void x) {
    if (node.getKind()==Tree.Kind.LOGICAL_COMPLEMENT)
      map(node,begin(node),begin(node.getExpression()),"!",true);
    return super.visitUnary(node,x);
  }
  public Void visitLiteral(LiteralTree node, Void x) {
    if (node.getKind()==Tree.Kind.BOOLEAN_LITERAL || node.getKind()==Tree.Kind.INT_LITERAL)
      map(node,begin(node),end(node),node.getValue().toString(),
        node.getKind()==Tree.Kind.BOOLEAN_LITERAL);
    return null;
  }
  public Void visitMemberSelect(MemberSelectTree node, Void x) {
    String name=node.getIdentifier().toString();
    if (name.matches("(?:ROUND_)?(?:HALF_UP|HALF_DOWN|HALF_EVEN|UP|DOWN|CEILING|FLOOR)"))
      map(node,end(node)-name.length(),end(node),name,false);
    return super.visitMemberSelect(node,x);
  }
  public Void visitMethodInvocation(MethodInvocationTree node, Void x) {
    if (node.getMethodSelect() instanceof MemberSelectTree m) {
      String name=m.getIdentifier().toString();
      map(node,end(m)-name.length(),end(m),name,false);
    }
    return super.visitMethodInvocation(node,x);
  }

  public static void main(String[] args) throws Exception {
    JavaCompiler compiler=ToolProvider.getSystemJavaCompiler();
    try(StandardJavaFileManager fm=compiler.getStandardFileManager(null,null,java.nio.charset.StandardCharsets.UTF_8)) {
      Map<Path,List<Site>> files=new LinkedHashMap<>();
      for(int i=0;i<args.length;i+=5) {
        Site s=new Site(args[i],Integer.parseInt(args[i+2]),args[i+3],args[i+4]);
        files.computeIfAbsent(Path.of(args[i+1]), p->new ArrayList<>()).add(s);
      }
      DiagnosticCollector<JavaFileObject> issues=new DiagnosticCollector<>();
      JavacTask task=(JavacTask)compiler.getTask(null,fm,issues,List.of("-proc:none","-implicit:none"),null,
        fm.getJavaFileObjectsFromPaths(files.keySet()));
      SourcePositions positions=Trees.instance(task).getSourcePositions();
      for(CompilationUnitTree unit:task.parse()){
        Path path=Path.of(unit.getSourceFile().toUri());
        PathMapper pm=new PathMapper(unit,positions,unit.getSourceFile().getCharContent(false).toString(),files.get(path));
        for(Tree type:unit.getTypeDecls()) if(type instanceof ClassTree cls) {
          for(Tree member:cls.getMembers()) if(member instanceof MethodTree method && method.getBody()!=null) {
            pm.fn=method.getName().toString();
            pm.scan(method.getBody(),null);
          }
        }
      }
      for(var issue:issues.getDiagnostics()) if(issue.getKind()==Diagnostic.Kind.ERROR) throw new Exception();
    }
  }
}
`

// A probe never evaluates the wrapped expression twice or reads its
// operands. Wrapping the whole binary tree preserves Java short circuiting.
function recorder(pkg,size){
 return `package ${pkg};
public final class PathHits {
  private static final int[][] n=new int[${size}][3];
  private static Thread owner;
  private static int current;
  public static void start(int index) {
    for(int[] row:n) java.util.Arrays.fill(row,0);
    current=index;
    owner=Thread.currentThread();
  }
  public static void finish() {
    owner=null;
    StringBuilder out=new StringBuilder("${pkg} "+current);
    for(int[] row:n) out.append(' ').append(row[0]).append(',').append(row[1]).append(',').append(row[2]);
    System.out.println(out);
  }
  private static void add(int i, int col){
    if(Thread.currentThread()!=owner || n[i][col]>=1000000) throw new AssertionError();
    n[i][col]++;
  }
  public static boolean test(int i,boolean v){ add(i,v?1:2);return v; }
  public static <V> V seen(int i,V v){ add(i,0);return v; }
  ${['byte','short','int','long','float','double','char','boolean'].map(t=>
   'public static '+t+' seen(int i,'+t+' v){ add(i,0);return v; }').join('\n  ')}
}
`
}

function driver(source,pkg,cases){
 const lines=source.split('\n')
 if(lines.length!==cases*6+5||lines[0]!=='public final class IntentAcceptanceProbe {'||
    lines[1]!=='  public static void main(String[] args) {'||lines.slice(-3).join('\n')!=='  }\n}\n')bad()
 for(let i=0;i<cases;i++){
  const k=2+6*i
  if(lines[k]!=='    try {'||!/^      [\w.]+ value = [^;{}]+;$/.test(lines[k+1])||
     !lines[k+2].startsWith('      String actual = ')||!lines[k+3].startsWith('      boolean pass = "')||
     !lines[k+4].startsWith('      System.out.println("IR1 '+i+' " + ')||
     lines[k+5]!=='    } catch (Exception ex) { System.out.println("IR1 '+i+' ERROR"); }')bad()
  lines[k+1]='      '+pkg+'.PathHits.start('+i+');\n'+lines[k+1]+'\n      '+pkg+'.PathHits.finish();'
 }
 return lines.join('\n')
}

function wrap(text,ranges,pkg){
 const inserts=[]
 for(const {index,a,b,condition} of ranges){
  inserts.push({pos:a,order:-b,body:pkg+'.PathHits.'+(condition?'test':'seen')+'('+index+', ('},
    {pos:b,order:-a,body:'))'})
 }
 inserts.sort((x,y)=>x.pos-y.pos||x.order-y.order)
 let from=0,out=''
 for(const {pos,body} of inserts){
  out+=text.slice(from,pos)+body
  from=pos
 }
 return out+text.slice(from)
}

function results(output,baseline,sites,ranges,pkg,cases){
 const lines=output.split('\n'),expected=baseline.split('\n')
 if(lines.length!==2*cases+1||lines.at(-1)!=='')bad()
 const items=sites.map(({id})=>({id,hits:[],yes:[],no:[]}))
 for(let i=0;i<cases;i++){
  const [nonce,num,...bits]=lines[2*i].split(' ')
  if(lines[2*i+1]!==expected[i]||nonce!==pkg||num!==String(i)||bits.length!==sites.length)bad()
  for(const [k,s] of bits.entries()){
   if(!/^\d{1,7},\d{1,7},\d{1,7}$/.test(s))bad()
   const [hits,yes,no]=s.split(',').map(Number)
   if(Math.max(hits,yes,no)>1000000||!ranges.has(k)&&(hits||yes||no)||
      (ranges.get(k)?.condition?hits:yes||no))bad()
   if(hits||yes||no)items[k].hits.push(i+1)
   if(yes)items[k].yes.push(i+1)
   if(no)items[k].no.push(i+1)
  }
 }
 return items.filter((_,i)=>ranges.has(i))
}

export function coverageRequest({ids,source,className,caseCount,baselineStdout,sites}){
 if(!Number.isInteger(caseCount)||caseCount<1||caseCount>5||className!=='IntentAcceptanceProbe'||
    typeof baselineStdout!=='string'||baselineStdout.length>2048||ids.length!==sites.length)bad()
 const passed=baselineStdout.split('\n')
 if(passed.length!==caseCount+1||passed.pop()!==''||
    !passed.every((line,i)=>line.startsWith('IR1 '+i+' PASS ')&&/^IR1 [0-4] PASS \S+$/.test(line)))bad()
 const pkg='irpath'+randomBytes(16).toString('hex')
 const driverSource=driver(source,pkg,caseCount)
 const files=new Map(),ranges=new Map()
 const guard=()=>{for(const site of sites)site.guard()}
 return {
  guard,driverSource,
  bind(...args){for(const site of sites)site.bind(...args)},
  async collect(name,bytes,dest,stage){
   const site=sites.find(x=>x.file===name)
   if(!site)return false
   const text=decoder.decode(bytes)
   if(digest(bytes)!==site.hash||files.has(name))bad()
   const file=path.join(stage,'Input'+files.size+'.java')
   await writeFile(file,bytes,create)
   files.set(name,{text,file,dest})
   return true
  },
  async build(stage,parse){
   guard()
   const args=[]
   for(const [index,site] of sites.entries()){
    const input=files.get(site.file)
    if(!input||input.text.slice(site.at,site.at+site.from.length)!==site.from)bad()
    args.push(String(index),input.file,String(site.at),site.from,site.method)
   }
   const helper=path.join(stage,'PathMapper.java')
   await writeFile(helper,mapper,create)
   const output=await parse(['--source','17',helper,...args])
   guard()
   if(!output)bad()
   for(const row of decoder.decode(output).trim().split('\n').filter(Boolean)){
    const m=row.match(/^(\d{1,2}) (\d{1,7}) (\d{1,7}) ([BV])$/)
    if(!m)bad()
    const index=Number(m[1]),a=Number(m[2]),b=Number(m[3]),site=sites[index]
    if(!site||ranges.has(index)||a>site.at||b<site.at+site.from.length||b>files.get(site.file).text.length)bad()
    ranges.set(index,{index,a,b,condition:m[4]==='B'})
   }
   const stamped=[]
   for(const [name,{text,dest}] of files){
    const body=Buffer.from(wrap(text,[...ranges.values()].filter(r=>sites[r.index].file===name),pkg))
    await writeFile(dest,body,create)
    stamped.push({file:dest,hash:digest(body)})
   }
   const support=path.join(stage,'PathHits.java')
   const body=Buffer.from(recorder(pkg,sites.length))
   await writeFile(support,body,create)
   stamped.push({file:support,hash:digest(body)})
   const source=path.join(stage,'IntentAcceptanceProbe.java')
   stamped.push({file:source,hash:digest(Buffer.from(driverSource))})
   return {support,stamped}
  },
  read(output){
   guard()
   return {stdout:baselineStdout,coverage:results(output,baselineStdout,ids.map(id=>({id})),ranges,pkg,caseCount)}
  }
 }
}
