import { createHash } from "node:crypto";
import type { CoursePreview, CourseStepUsage, StudentStepView } from "./course-contracts.js";
import { enumerateSegments, segmentGraph, segmentGraphSchema, type SegmentGraph } from "./segment-counting.js";
import type { TeachingCapabilityId } from "./contracts.js";
import type { AdaptivePlan } from "./adaptive-segment-course.js";

interface SourceRef { document: string; section: string }
interface ReviewedQuestion {
  student: StudentStepView;
  usage: CourseStepUsage;
  contextQuestionIds: string[];
  parentScript: string;
  reason: string;
  teacher: { answer: string; capabilities: TeachingCapabilityId[]; total: number | null; pairs: { from: string; to: string }[] | null; helpRule: string };
  source: SourceRef;
}
interface TeacherCase { id: string; title: string; scenario: string; judgement: string; source: SourceRef }
export interface ReviewedCourseTemplate {
  adaptivePlan?: AdaptivePlan;
  schemaVersion: 1;
  templateId: "segment-counting-v1";
  sourceKind: "reviewed_template";
  title: string;
  provenance: { documentVersion: "1.0"; documents: { path: string; sha256: string }[] };
  preview: Omit<CoursePreview, "steps">;
  questions: ReviewedQuestion[];
  teacherCases: TeacherCase[];
}
const studentDoc = "docs/teaching/segment-counting-v1/03-学生题册.md";
const teacherDoc = "docs/teaching/segment-counting-v1/04-教师答案与判定.md";
const core = new Set(["D01", "D02", "G02", "G03", "G04", "I01", "I03"]);
function question(
  id: string, title: string, kind: StudentStepView["kind"], graph: SegmentGraph | null,
  prompt: string, parentScript: string, reason: string, answer: string,
  capabilities: TeachingCapabilityId[], total: number | null = null,
  scaffold: StudentStepView["scaffold"] = null,
): ReviewedQuestion {
  return {
    student: { id, questionId: id, title, kind, graph,
      prompt: "本页规则：只数两个不同的已标记位置之间的主线段；位置标记本身不另算。\n\n" + prompt,
      scaffold, usesPreviousGraph: id === "I03" || id === "I04" },
    usage: core.has(id) ? "core" : id === "I02" ? "alternative" : id.startsWith("R") ? "followup" : "support",
    contextQuestionIds: id === "I03" || id === "I04" ? ["I01", "I02"] : [],
    parentScript, reason,
    teacher: { answer, capabilities, total, pairs: graph && total !== null ? enumerateSegments(graph) : null,
      helpRule: kind === "teaching" ? "教学支架及示范单列，不作无提示迁移；给出局部或完整答案记曝光。" : "先保留首次作答；逐字读题单列访问支持，给方法记提示，给答案记曝光。" },
    source: { document: studentDoc, section: id },
  };
}

/** Server-owned, reviewed v1 package. It does not inspect or generate uploaded material. */
export function reviewedSegmentCourse(): ReviewedCourseTemplate {
  const abc = () => segmentGraph(["A", "B", "C"]);
  const i01 = segmentGraph(["U", "V", "W", "X", "Y", "Z"]);
  const i02 = segmentGraph(["L", "M", "N", "O", "P", "Q", "R"]);
  return {
    schemaVersion: 1, templateId: "segment-counting-v1", sourceKind: "reviewed_template", title: "线段计数：不重不漏地找全",
    provenance: { documentVersion: "1.0", documents: [
      { path: "docs/teaching/segment-counting-v1/01-完整教学脚本.md", sha256: "e44c89a07ac171446900a98ab409e014aa7dc0142669c48bfc0a903fdc94a5ba" },
      { path: studentDoc, sha256: "f200c28c5b56af54a09f01a777e5408f2b729efdc8d230e1ef23162dd2c5a452" },
      { path: teacherDoc, sha256: "7a008df78ebd80c739a08aa02c80aaa3cd53aee2ca6a644fc639e35772480df8" },
    ] },
    preview: {
      goal: "在一张未看过解答的新图上，找全不同线段，并用记录或操作说明没有漏掉或重复。",
      prerequisites: ["能逐个辨认主线上的标记位置", "能用两个不同标记位置指出一条线段的两端；需要时先补救"],
      estimatedMinutes: 15,
      adultSupport: ["按需要逐字读题、放大或忠实代记，不替孩子选端点", "教学阶段照读所选台词；独立题提交前不提示方法或答案", "记录实际帮助；孩子想停时保存位置，不要求一次做完题库"],
      adaptationNote: "这是受审核的标准样板课，尚未根据孩子学情自动适配，也不是上传资料自动生成。推荐题号仅为参考主线，可拆开；G04可延后。其余任务按需要选用，不要求做完16题。",
      recommendedQuestionIds: ["D01", "D02", "G02", "G03", "G04", "I01", "I03"],
    },
    questions: [
      question("D01", "先看看自己的找法", "diagnostic", abc(),
        "找出图中所有的线段。可以把名字写下来，也可以一条一条指给陪学的大人看。",
        "先不教顺序、不说总数，照读并记录实际指出的线段。若只列AB、BC，先问清原想法；只有明确否认AC时才判断跨标记概念需补救。",
        "短诊断；沉默时可重读或改指图，不能直接记不会。", "AB、AC、BC，共3条。", ["C1", "C2", "C3"], 3),
      question("D02", "认清一条线段的两端", "diagnostic", segmentGraph(["E", "F", "G", "H"]),
        "请在图上指出线段EG。它的两个端点分别是谁？从一个端点沿这条线段走到另一个端点，中间经过哪个标记位置？",
        "可逐字读所有名称，但不替孩子指出E、G。记录所指两端和中间位置；这题不测线段总数。", "需要核查端点含义时选用，不把识字困难当数学错误。", "端点E、G，中间经过F；H不在EG内。", ["C1"]),
      question("D03", "四位置自由列举", "diagnostic", segmentGraph(["K", "L", "M", "N"]),
        "找出图中所有的线段。把找到的线段记下来，或者一条一条指给陪学的大人看。",
        "需要核查漏长段、无序枚举时选这题；不要预先指定起点。完整列举却写错总数时，分开保留枚举证据。", "可选补充诊断；已有清楚枚举证据可以跳过。", "KL、KM、KN、LM、LN、MN，共6条。", ["C1", "C2", "C3", "C4"], 6),
      question("D04", "两个名字是不是两条", "diagnostic", abc(),
        "小宁先写了AB，又写了BA。他说：这是两条不同的线段。你同意吗？请在图上说明你的想法。",
        "先记录判断和指图。若认为方向不同就有两条，教学时再正反描同一段作对照；不能把教学后改答回填首次。", "仅在需要查反向重复时选用；不要暗示不同意。", "不同意；两个名字占据同一部分，两端相同，只算一条。", ["C1", "C3"]),
      question("G01", "中间有标记也能是一整条", "teaching", abc(),
        "请在图上描出线段AC，指出它的两个端点。B在你描出的线段上吗？请指给陪学的大人看。",
        "只在需要时沿A到C描一次：这一整条选的两端是A和C，中间经过B。让孩子再指两端；反复仍难就暂停，先不扩大图。", "仅有明确跨标记误解时补概念；若只是漏写，优先检查枚举顺序。", "整条AC的两端是A、C，B是中间标记。", ["C1"]),
      question("G02", "有顺序地找全", "teaching", segmentGraph(["A", "B", "C", "D"]),
        "按照分组把线段记下来。每一组从指定的位置出发，只连接它右边的标记位置。把各组条数加起来。",
        "一次只问一组：固定A只向右找，再换B、C。得到3、2、1，合计6；D右边无点。每条归到左端点组，所以不重不漏。已有方法证据就缩短示范。", "标准方法教学；先修困难或去重困难时放慢，已会可跳过。", "A组AB、AC、AD；B组BC、BD；C组CD；3＋2＋1＝6。", ["C2", "C3", "C4"], 6, { type: "group_table", startLabels: ["A", "B", "C"] }),
      question("G03", "间距不同的新图练习", "practice", segmentGraph(["P", "Q", "R", "S", "T"], "horizontal", [0, 3 / 28, 11 / 28, 16 / 28, 1]),
        "找出图中所有的线段。请留下你的记录，或者指给陪学的大人看你是怎么找的。",
        "首次不填组数、不提醒从左边找；提交后核对4、3、2、1，共10。需要帮助时记录具体内容；这次课堂练习不能代替后面的新点数验收。", "课堂小图运用；根据实际遗漏或重复选择补救。", "PQ、PR、PS、PT；QR、QS、QT；RS、RT；ST，共10条。", ["C1", "C2", "C3", "C4", "C5"], 10),
      question("G04", "回看样板原题的重绘图", "teaching", segmentGraph("ABCDEFGHIJK".split("")),
        "根据样板原题重绘；字母是为这次学习补充的位置名称。按分组数线段：每组从指定位置出发，只连接右边的标记位置，再把各组条数加起来。",
        "原图本来带55解析，默认保留曝光背景。这是已知原型回看，不作独立迁移。逐组口述10、9到1，不必机械描完55条；疲劳时放到下次。", "可延后的原题应用；这里是固定样板原型，当前工作区上传内容不改变本图。", "A到J组依次10、9、8、7、6、5、4、3、2、1，K组0，共55条。", ["C2", "C3", "C4"], 55, { type: "group_table", startLabels: "ABCDEFGHIJ".split("") }),
      question("G05", "只核对这次加法", "teaching", null,
        "小宁数另一幅图时，已经核对过每一组的条数。他写成：10＋9＋8＋7＋6＋5＋4＋3＋2＋1＝54。请只检查这次加法算得是否正确；如需修改，留下检查过程。",
        "54是题干故意给的错误示例，不能说孩子原创算错或断言漏加最后1。先看实际过程，需要时逐项勾对或配对；正确结果55。枚举已有成果保留。", "仅核验给定和式；未纠正错误不等于已经确定算术薄弱。", "和是55，不是54；可逐项累计或配成五组11。", ["C4"]),
      question("G06", "换个方向练一次", "practice", segmentGraph(["H", "J", "K", "L", "M"], "vertical"),
        "找出图中所有的线段。请留下你的记录，或者指给陪学的大人看你是怎么找的。",
        "需要转向支架时才选。可用从上到下分组，得到4、3、2、1，共10；若先提示固定上端点，记数学帮助，不算独立方向迁移。", "可选方向练习；做过后，后续竖图就不是首次接触竖直排列。", "HJ、HK、HL、HM；JK、JL、JM；KL、KM；LM，共10条。", ["C1", "C2", "C3", "C4", "C5"], 10),
      question("I01", "即时新图", "assessment", i01,
        "图中一共有多少条线段？你可以在这里记录。",
        "只逐字读题，先保留首次总数与自发过程。提交后再用I03的中性追问；不提示固定U、不报组数。若已曝光就换I02；只报15时方法仍待观察。", "优先的未曝光即时题；有帮助时保留首次失败，不反复刷到通过。", "各组5、4、3、2、1，完整15对；合计15。", ["C1", "C2", "C3", "C4", "C5"], 15),
      question("I02", "备用即时新图", "assessment", i02,
        "图中一共有多少条线段？你可以在这里记录。",
        "仅I01已用或已曝光等需要替换时选；记录前题帮助史。七位置比I01规模更大，不称严格等难平行卷；算术负担另记。", "备用题，不是必须追加的一关；无未曝光题就记尚未验收。", "各组6、5、4、3、2、1，完整21对；合计21。", ["C1", "C2", "C3", "C4", "C5"], 21),
      question("I03", "说明怎样不重不漏", "reflection", null,
        "继续看你刚才完成的那幅图。请用自己的话、记录，或者指图说明：你怎么知道没有漏掉线段？你怎么知道没有把同一条线段重复计算？",
        "必须保留实际所选I01或I02图，提交后才逐字追问。记录首次过程与追问后展示的过程，不能回填；标准追问不指定固定起点。", "沿用即时题的方法追问，不是另一张新图；指图操作也可作为解释。", "核对完整覆盖所有不同端点对，且每对只计一次；I01为15对，I02为21对。", ["C2", "C3", "C5"]),
      question("I04", "分开看分组与相加", "reflection", null,
        "继续看你刚才完成的那幅图。请先写出或指明你分的各组，再记录每组条数；最后把这些数加起来。",
        "沿用实际I01/I02图，不另外建新图。此前已自发分组时只是澄清已有记录；首次由此给分组策略则记P，不能倒算即时题独立成功。", "只在需要分离枚举和求和时选用，不重复增加新图证据。", "沿I01可为5、4、3、2、1和15；沿I02可为6、5、4、3、2、1和21。", ["C2", "C3", "C4"]),
      question("R01", "后续变化图复查", "review", segmentGraph(["甲", "乙", "丙", "丁", "戊", "己", "庚"], "vertical"),
        "图中一共有多少条线段？请留下记录，或者指图说明你是怎么找全的。",
        "后续方便时使用，记录真实间隔、期间练习和曝光。相对I01同时换数量/标签/方向；相对I02点数相同；用过G06则方向不新。失败先查过程，不能直接归因为不会竖图。", "后续保留观察，不按经过24小时自动升级；21可能已见，仍需方法证据。", "上端点组6、5、4、3、2、1，共21条。", ["C1", "C2", "C3", "C4", "C5"], 21),
      question("R02", "较小变化图复查", "review", segmentGraph(["a", "b", "c", "d", "e"], "horizontal", [0, 3 / 24, 13 / 24, 17 / 24, 1]),
        "图中一共有多少条线段？请留下记录，或者指图说明你是怎么找全的。",
        "选适合当次负担的一题复查。五位置课堂出现过，不能宣称全新数量迁移；只报10不够，记录实际端点组合、帮助与间隔。", "较小规模的后续变化图；R01已曝光或负担不合适时按实际选用。", "ab、ac、ad、ae；bc、bd、be；cd、ce；de，共10条。", ["C1", "C2", "C3", "C4", "C5"], 10),
    ],
    teacherCases: [
      { id: "R03", title: "只报55的反证", scenario: "原题背出55，D03却只列相邻段，并认为跨标记长段不算。", judgement: "原题结果可复述不代表掌握；C1/C2有困难，C3/C4未充分观察，回小图补救。", source: { document: teacherDoc, section: "R03" } },
      { id: "X01", title: "逐点对应困难", scenario: "D01逐个指出位置时反复漏B或重复指点，放大并允许指图后仍不稳定。", judgement: "先核查任务访问和逐点对应，暂缓大图；不直接标成不会枚举或心理诊断。", source: { document: teacherDoc, section: "X01" } },
      { id: "X02", title: "不能口述但能操作", scenario: "D03无法完整口述，却独立描全六对，成人只原样代记。", judgement: "接受可核对的C1/C2/C3操作证据；不因口述困难判错，也不补未测能力。", source: { document: teacherDoc, section: "X02" } },
      { id: "X03", title: "求助后不回填独立", scenario: "I01首次答5，成人提示固定U只向右找，之后列全并答15。", judgement: "保留首次独立未成功和策略提示后成功；不得记录成I01首次独立通过。", source: { document: teacherDoc, section: "X03" } },
    ],
  };
}

export function coursePreview(template: ReviewedCourseTemplate): CoursePreview {
  return { ...structuredClone(template.preview), ...(template.adaptivePlan ? { adaptivePlan: structuredClone(template.adaptivePlan) } : {}), steps: template.questions.map((q) => ({
    id: q.student.id, title: q.student.title, kind: q.student.kind, questionId: q.student.questionId,
    usage: q.usage, contextQuestionIds: [...q.contextQuestionIds], childPrompt: q.student.prompt,
    graph: structuredClone(q.student.graph), scaffold: structuredClone(q.student.scaffold), usesPreviousGraph: q.student.usesPreviousGraph,
    parentScript: q.parentScript, reason: q.reason,
  })) };
}
export function studentStep(template: ReviewedCourseTemplate, id: string): StudentStepView | null {
  const q = template.questions.find((q) => q.student.id === id);
  return q ? structuredClone(q.student) : null;
}
export function stableCourseJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableCourseJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${stableCourseJson(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
export const courseContentHash = (value: unknown) => createHash("sha256").update(stableCourseJson(value)).digest("hex");
export function validateReviewedCourse(template: ReviewedCourseTemplate): void {
  const ids = ["D01", "D02", "D03", "D04", "G01", "G02", "G03", "G04", "G05", "G06", "I01", "I02", "I03", "I04", "R01", "R02"];
  if (template.schemaVersion !== 1 || template.templateId !== "segment-counting-v1" || template.sourceKind !== "reviewed_template"
    || template.questions.map((q) => q.student.id).join() !== ids.join()
    || template.teacherCases.map((c) => c.id).join() !== "R03,X01,X02,X03") throw Error("invalid_reviewed_course");
  for (const q of template.questions) {
    if (q.student.id !== q.student.questionId || !q.student.prompt || !q.parentScript || !q.reason || q.source.section !== q.student.id) throw Error("invalid_reviewed_question");
    if (q.student.graph) segmentGraphSchema.parse(q.student.graph);
    if (q.teacher.total !== null && (!q.student.graph || q.teacher.total !== enumerateSegments(q.student.graph).length
      || courseContentHash(q.teacher.pairs) !== courseContentHash(enumerateSegments(q.student.graph)))) throw Error("invalid_reviewed_answer");
    if (q.student.usesPreviousGraph !== (q.contextQuestionIds.length > 0)) throw Error("invalid_reviewed_context");
  }
}
