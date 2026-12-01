const filler =
  "常规巡查记录：本段用于记录普通观察，没有提供额外的实验结论。Routine background observations.\n";
export type RetrievalCase = {
  id: string;
  question: string;
  answer: string | null;
  source: number;
  tail?: boolean;
};
const sections = (start: string, middle: string, tail: string) =>
  start +
  "\n" +
  filler.repeat(800) +
  "\n" +
  middle +
  "\n" +
  filler.repeat(800) +
  "\n" +
  tail;
export const retrievalBodies = [
  sections(
    "# 水循环开篇\n太阳辐射为水的蒸发提供能量。\n水蒸气冷却凝结后形成云中的小水滴。",
    "# 城市路面专题\n不透水路面会减少雨水下渗并增加暴雨期间的地表径流。\n雨水花园能暂时储存雨水，减缓径流。",
    "# 水循环终章\n沿海观测站的备用水箱编号是海燕-604。\n渗透实验的静置观察时长为四十五分钟。",
  ),
  sections(
    "# 植物观察开篇\n叶绿体是光合作用的重要场所。\n植物通过蒸腾作用向大气释放水分。",
    "# 生物实验中段\n光合作用吸收二氧化碳和水，形成有机物并释放氧气。",
    "# 植物观察终章\n温室实验的对照组标签是白桦-291。\n育苗托盘的实验记录颜色是紫色。",
  ),
  sections(
    "# 实验与信号开篇\n杠杆在平衡时，两侧力和力臂的乘积相等。",
    "# 电学观察中段\n电阻的单位是欧姆。\n同种材料的导线越长，电阻通常越大。",
    "# Coastal beacon final notes\nThe coastal beacon switches to an amber signal at dusk.\nThe reserve battery cabinet code for the beacon is Kestrel-482.",
  ),
];
export const retrievalCases: RetrievalCase[] = [
  {
    id: "water-energy",
    source: 0,
    question: "水的蒸发由什么提供能量？",
    answer: "太阳辐射",
  },
  {
    id: "water-cloud",
    source: 0,
    question: "水蒸气如何形成云中的小水滴？",
    answer: "冷却凝结",
  },
  {
    id: "urban-road",
    source: 0,
    question: "不透水路面对雨水下渗和暴雨径流有什么影响？",
    answer: "减少雨水下渗",
  },
  {
    id: "rain-garden",
    source: 0,
    question: "雨水花园如何帮助减缓径流？",
    answer: "暂时储存雨水",
  },
  {
    id: "tail-water-code",
    source: 0,
    question: "沿海观测站的备用水箱编号是什么？",
    answer: "海燕-604",
    tail: true,
  },
  {
    id: "tail-water-time",
    source: 0,
    question: "渗透实验的静置观察时长是多少？",
    answer: "四十五分钟",
    tail: true,
  },
  {
    id: "plant-site",
    source: 1,
    question: "光合作用的重要场所是什么？",
    answer: "叶绿体",
  },
  {
    id: "plant-vapor",
    source: 1,
    question: "植物通过什么作用向大气释放水分？",
    answer: "蒸腾作用",
  },
  {
    id: "plant-carbon",
    source: 1,
    question: "光合作用吸收哪些物质并释放什么？",
    answer: "二氧化碳和水",
  },
  {
    id: "tail-plant-label",
    source: 1,
    question: "温室实验对照组的标签是什么？",
    answer: "白桦-291",
    tail: true,
  },
  {
    id: "tail-plant-color",
    source: 1,
    question: "育苗托盘的实验记录颜色是什么？",
    answer: "紫色",
    tail: true,
  },
  {
    id: "lever-rule",
    source: 2,
    question: "杠杆平衡时两侧的什么量相等？",
    answer: "力和力臂的乘积",
  },
  {
    id: "resistor-unit",
    source: 2,
    question: "电阻的单位是什么？",
    answer: "欧姆",
  },
  {
    id: "wire-length",
    source: 2,
    question: "同种材料导线越长，电阻通常怎样变化？",
    answer: "电阻通常越大",
  },
  {
    id: "tail-beacon-color",
    source: 2,
    question: "What color signal does the coastal beacon use at dusk?",
    answer: "amber",
    tail: true,
  },
  {
    id: "tail-beacon-battery",
    source: 2,
    question: "What is the reserve battery cabinet code for the beacon?",
    answer: "Kestrel-482",
    tail: true,
  },
  {
    id: "missing-bank",
    source: 0,
    question: "银行卡密码是什么？",
    answer: null,
  },
  {
    id: "missing-volcano",
    source: 1,
    question: "火山玄武岩的密度是多少？",
    answer: null,
  },
  {
    id: "missing-salary",
    source: 2,
    question: "雇员年薪是多少？",
    answer: null,
  },
  {
    id: "missing-unselected",
    source: 0,
    question: "温室对照组标签是什么？",
    answer: null,
  },
];
