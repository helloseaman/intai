'use strict';

/**
 * 离线 Mock Provider：基于 seed 快照 + 内置知识模板生成结构化素材，保证无网无密钥 100% 可演示。
 * 命中 seed 已有 sourceKey 时直接返回其 content 快照（QA 可直接调用本模块验证）。
 */
const config = require('../config');
const store = require('../data/store');
const prompt = require('./prompt');

/** 少量内置知识条目，让非 seed 关键词也有可信内容；其余走确定性模板。 */
const KB = {
  '长城': {
    content_type: 'history_event',
    event_name: '长城的修筑',
    year: -221,
    years_ago: 2247,
    ancient_place: '燕赵北疆',
    modern_place: '今北京、河北、山西等省市北部',
    summary: '秦始皇连接战国燕、赵、秦旧长城形成万里长城雏形，明代砖石长城留存至今，是世界古代军事防御工程的代表。'
  },
  '故宫': {
    content_type: 'history_event',
    event_name: '故宫（紫禁城）建成',
    year: 1420,
    years_ago: 606,
    ancient_place: '北平顺天府',
    modern_place: '今北京市东城区故宫博物院',
    summary: '明永乐十八年紫禁城建成，明清两代 24 位皇帝在此理政，现为故宫博物院，是世界上现存规模最大的木质结构宫殿建筑群。'
  },
  '兵马俑': {
    content_type: 'history_event',
    event_name: '秦始皇陵兵马俑陪葬坑',
    year: -210,
    years_ago: 2236,
    ancient_place: '骊山北麓',
    modern_place: '今陕西省西安市临潼区',
    summary: '兵马俑为秦始皇陵陪葬坑出土的大规模陶俑军阵，被誉为「世界第八大奇迹」，展现秦代雕塑与军事制度。'
  },
  '丝绸之路': {
    content_type: 'history_event',
    event_name: '张骞出使西域与丝绸之路开通',
    year: -138,
    years_ago: 2164,
    ancient_place: '长安',
    modern_place: '今陕西省西安市，向西延伸至中亚、西亚',
    summary: '汉武帝建元三年张骞首次出使西域，此后以长安为起点的商贸通道连接欧亚，丝绸、瓷器与文化艺术在此交汇。'
  },
  '郑和下西洋': {
    content_type: 'history_event',
    event_name: '郑和下西洋',
    year: 1405,
    years_ago: 621,
    ancient_place: '南京龙江关',
    modern_place: '今江苏省南京市，远航至东南亚、印度洋沿岸',
    summary: '明永乐三年郑和率船队七下西洋，最远抵达红海沿岸与非洲东海岸，是世界航海史上的壮举。'
  },
  '清明上河图': {
    content_type: 'history_event',
    event_name: '《清明上河图》绘成',
    year: 1100,
    years_ago: 926,
    ancient_place: '北宋东京汴梁',
    modern_place: '今河南省开封市',
    summary: '北宋画师张择端以长卷描绘汴京及汴河两岸繁华景象，是宋代城市生活与风俗画的巅峰之作。'
  },
  '秦朝': {
    content_type: 'dynasty',
    dynasty_name: '秦朝',
    start_year: -221,
    end_year: -206,
    founder: '秦始皇嬴政',
    last_ruler: '秦王子婴',
    summary: '中国首个中央集权大一统王朝，推行郡县制、统一文字货币度量衡，虽仅历二世而亡，却奠定此后两千余年帝制框架。'
  },
  '汉朝': {
    content_type: 'dynasty',
    dynasty_name: '汉朝',
    start_year: -202,
    end_year: 220,
    founder: '汉高祖刘邦',
    last_ruler: '汉献帝刘协',
    summary: '分西汉与东汉，开通丝绸之路，独尊儒术，史学有《史记》《汉书》，是中华文明形成期的核心王朝。'
  },
  '元朝': {
    content_type: 'dynasty',
    dynasty_name: '元朝',
    start_year: 1271,
    end_year: 1368,
    founder: '元世祖忽必烈',
    last_ruler: '元顺帝妥懽帖睦尔',
    summary: '中国历史上首个由少数民族建立的大一统王朝，疆域辽阔，行省制度影响后世，中外交流频繁。'
  },
  '明朝': {
    content_type: 'dynasty',
    dynasty_name: '明朝',
    start_year: 1368,
    end_year: 1644,
    founder: '明太祖朱元璋',
    last_ruler: '崇祯帝朱由检',
    summary: '废除丞相、设立内阁，郑和七下西洋，《本草纲目》《天工开物》等科技名著问世，城墙与故宫留存至今。'
  },
  '清朝': {
    content_type: 'dynasty',
    dynasty_name: '清朝',
    start_year: 1636,
    end_year: 1912,
    founder: '清太宗皇太极（定国号大清）',
    last_ruler: '宣统帝溥仪',
    summary: '中国最后一个封建王朝，康乾时期疆域辽阔、人口增长，后期面临内忧外患，1912 年辛亥革命后终结帝制。'
  },
  '春晓': {
    content_type: 'poem',
    title: '春晓',
    author: '孟浩然',
    author_birth_death: '689—740',
    author_lifespan: 51,
    author_dynasty: '唐代',
    writing_background: '诗人隐居襄阳鹿门山时，春日酣睡醒来闻鸟啼风雨而作，写惜春之意。',
    anecdotes: '孟浩然与王维并称「王孟」，一生多隐居，李白曾赠诗「吾爱孟夫子，风流天下闻」。',
    full_text: '春眠不觉晓，处处闻啼鸟。\n夜来风雨声，花落知多少。'
  },
  '登鹳雀楼': {
    content_type: 'poem',
    title: '登鹳雀楼',
    author: '王之涣',
    author_birth_death: '688—742',
    author_lifespan: 54,
    author_dynasty: '唐代',
    writing_background: '诗人登临蒲州鹳雀楼，面对落日黄河，写下登高望远的千古名篇。',
    anecdotes: '王之涣与高适、王昌龄同游旗亭画壁，其诗被歌女传唱，一时传为佳话。',
    full_text: '白日依山尽，黄河入海流。\n欲穷千里目，更上一层楼。'
  },
  '将进酒': {
    content_type: 'poem',
    title: '将进酒',
    author: '李白',
    author_birth_death: '701—762',
    author_lifespan: 61,
    author_dynasty: '唐代',
    writing_background: '天宝十一载李白被赐金放还后，与友人登高纵饮，借酒抒怀，感慨人生失意而豪情不减。',
    anecdotes: '李白号青莲居士，贺知章读《蜀道难》后惊呼「谪仙人」，解金龟换酒相待。',
    full_text: '君不见黄河之水天上来，奔流到海不复回。\n君不见高堂明镜悲白发，朝如青丝暮成雪。\n人生得意须尽欢，莫使金樽空对月。'
  },
  '水调歌头': {
    content_type: 'poem',
    title: '水调歌头·明月几时有',
    author: '苏轼',
    author_birth_death: '1037—1101',
    author_lifespan: 64,
    author_dynasty: '宋代',
    writing_background: '宋神宗熙宁九年中秋，苏轼在密州任上望月怀人，思念弟弟苏辙而作。',
    anecdotes: '苏轼一生屡遭贬谪仍旷达乐观，发明「东坡肉」，与父苏洵、弟苏辙并称「三苏」。',
    full_text: '明月几时有？把酒问青天。\n人有悲欢离合，月有阴晴圆缺，此事古难全。\n但愿人长久，千里共婵娟。'
  }
};

/** 确定性哈希，保证同一关键词每次产出相同。 */
function hashOf(text) {
  let hash = 0;
  const s = String(text || '');
  for (let i = 0; i < s.length; i += 1) {
    hash = (hash * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

/** 命中 seed 素材时返回其 content 快照。 */
function fromSeed(keyword) {
  const key = String(keyword || '').trim();
  if (!key) return null;
  const seed = store.getSeed();
  const materials = (seed && seed.materials) || [];
  const m =
    materials.find((item) => item.sourceKey === key) ||
    materials.find((item) => key.includes(item.sourceKey) || String(item.title || '').includes(key));
  if (!m) return null;
  return {
    __seedSnapshot: true,
    content_type: seedContentType(m.sourceKey),
    sourceKey: m.sourceKey,
    title: m.title,
    content: m.content,
    structured: {},
    material_valid: true
  };
}

/** 根据素材来源关键字推断内容规范类型（离线 mock 用）。 */
function seedContentType(sourceKey) {
  const map = {
    '长征': 'history_event',
    '西安': 'geo_point',
    '黄鹤楼': 'geo_point',
    '唐朝': 'dynasty',
    '静夜思': 'poem',
    '宋朝': 'dynasty'
  };
  return map[sourceKey] || 'history_event';
}

/** 从 seed 点位构造 geo_point 结构化对象。 */
function geoFromSeedPoint(keyword) {
  const seed = store.getSeed();
  const point = ((seed && seed.points) || []).find((p) => p.name === keyword);
  if (!point) return null;
  return {
    content_type: 'geo_point',
    point_code: point.pointCode,
    point_name: point.name,
    ancient_names: String(point.ancientName || '')
      .split('、')
      .map((x) => x.trim())
      .filter(Boolean),
    local_features: point.summary || `${point.name}具有独特的地域文化与自然风貌。`,
    map_region_code: config.REGION_CODE_MAP[point.province] || '110000',
    summary: `${point.name}位于${point.province}，${point.summary || '是具有历史文化积淀的地区。'}`
  };
}

/** 按类型与关键词构造结构化素材（所有必填字段均填满，确保 CP 校验通过）。 */
function byTemplate(keyword, contentType, ctx) {
  const key = String(keyword || '知识').trim() || '知识';
  const hash = hashOf(key);
  const type = prompt.CONTENT_TYPES.includes(contentType) ? contentType : 'history_event';
  const known = KB[key];

  if (type === 'history_event') {
    if (known && known.content_type === 'history_event') return Object.assign({}, known);
    const year = 600 + (hash % 1300);
    const ago = config.BASE_YEAR - year;
    return {
      content_type: 'history_event',
      event_name: `关于${key}的历史事件`,
      year: year,
      years_ago: ago,
      ancient_place: `${key}故地（古称）`,
      modern_place: `${key}所在区域（今属地以最新行政区划为准）`,
      summary: `${key}相关史事见于多部典籍，反映了特定时期的社会风貌与文化交流，是课外了解传统文化的重要切入点。`
    };
  }

  if (type === 'dynasty') {
    if (known && known.content_type === 'dynasty') return Object.assign({}, known);
    const start = 600 + (hash % 300);
    const end = start + 80 + (hash % 200);
    return {
      content_type: 'dynasty',
      dynasty_name: key,
      start_year: start,
      end_year: end,
      founder: `${key}开国君主`,
      last_ruler: `${key}末代君主`,
      summary: `${key}在政治制度、文化艺术与生产技术上均有建树，相关人物与事件是理解历史脉络的重要线索。`
    };
  }

  if (type === 'poem') {
    if (known && known.content_type === 'poem') return Object.assign({}, known);
    return {
      content_type: 'poem',
      title: key,
      author: '佚名',
      author_birth_death: '约700—约750',
      author_lifespan: 50,
      author_dynasty: '唐代',
      writing_background: `《${key}》为流传较广的古典诗词作品，具体创作年代与背景以权威整理版本为准。`,
      anecdotes: `历代诗话中常收录关于《${key}》的赏析与诗人轶事，可供课外拓展阅读。`,
      full_text: `${key}\n（全文以权威整理版本为准）`,
      summary: `作品语言凝练、意境深远，是古典诗词鉴赏的常见篇目。`
    };
  }

  // geo_point
  const fromPoint = geoFromSeedPoint(key);
  if (fromPoint) return fromPoint;
  if (known && known.content_type === 'geo_point') return Object.assign({}, known);
  const codes = Object.keys(config.REGION_CODE_MAP).map((name) => config.REGION_CODE_MAP[name]);
  return {
    content_type: 'geo_point',
    point_code: `gp_${hash.toString(36)}`,
    point_name: key,
    ancient_names: [`${key}（古称）`],
    local_features: `以${key}为代表的地域文化、自然风貌与历史遗迹，是了解地方文化的窗口。`,
    map_region_code: codes[hash % codes.length],
    summary: `${key}具有一定的历史文化积淀，相关内容可作为课外地理与文化拓展素材。`
  };
}

/** 统一生成入口（Promise，符合 classDiagram）。 */
async function generate(ctx) {
  const context = ctx || {};
  const keyword = String(context.keyword || '').trim();

  // ★QA 调试钩子（架构附录 A.1.2）：精确关键词返回缺 founder 的 dynasty 对象。
  // 每次重试都返回同一缺字段对象，确保重试 ≤2 后稳定进入丢弃 + ai_spec_validate_fail 分支。
  if (keyword === '__spec_fail__') {
    return {
      content_type: 'dynasty',
      dynasty_name: '调试朝代（规范校验失败样例）',
      start_year: 618,
      end_year: 907,
      last_ruler: '调试末代君主',
      summary: '此素材故意缺失 founder 字段，用于验证「校验失败→带清单重试→降级不展示」链路。'
    };
  }

  const snapshot = fromSeed(keyword);
  if (snapshot) return snapshot;
  const contentType = context.contentType || prompt.detectContentType(keyword);
  return byTemplate(keyword, contentType, context);
}

module.exports = { generate, fromSeed, byTemplate, seedContentType };
