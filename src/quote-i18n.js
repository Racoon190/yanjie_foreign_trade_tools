'use strict';

/*
 * 报价单英文输出用的本地翻译层。
 * ---------------------------------------------------------------
 * 报价单里的产品名、规格、付款方式、交货期、备注、目的港都是自由输入，
 * 切到 English 时之前只是换了表头（LABELS.en），正文仍是中文。
 * 这里用「句式规则 + 术语表」把常见外贸写法转成英文：
 *   1. 先跑句式规则（付款方式、交期、数量单位这类带数字的整句）；
 *   2. 再按最长匹配替换术语（车型、部件、品牌、港口、国家等）；
 *   3. 最后统一中英标点与空白。
 * 术语表里没有的中文会被保留，并通过 untranslated() 交给界面提示，
 * 不做任何猜测性直译。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.QuoteI18n = api;
})(typeof window !== 'undefined' ? window : null, function () {
  const PHRASE_RULES = [
    // 付款方式
    [/(\d+(?:\.\d+)?)\s*%\s*(?:T\/T|电汇)\s*(?:定金|订金)/gi, '$1% T/T deposit'],
    [/(\d+(?:\.\d+)?)\s*%\s*(?:定金|订金)/gi, '$1% deposit'],
    [/(\d+(?:\.\d+)?)\s*%\s*(?:预付|预付款)/gi, '$1% prepayment'],
    [/(\d+(?:\.\d+)?)\s*%\s*(?:尾款|余款)/gi, '$1% final payment'],
    [/尾款\s*(?:见|凭)\s*提单副本\s*(?:后)?\s*(?:付清|支付|付款)/gi, 'final payment against copy of B/L'],
    [/(?:见|凭)\s*提单副本\s*(?:后)?\s*(?:付清|支付|付款)/gi, 'against copy of B/L'],
    [/尾款\s*(?:发货前|装船前|出货前|出运前)\s*(?:付清|支付|付款)/gi, 'final payment before shipment'],
    [/(?:发货前|装船前|出货前|出运前)\s*(?:付清|支付|付款)/gi, 'before shipment'],
    [/尾款\s*(?:到港后|见货后)\s*(?:付清|支付|付款)/gi, 'final payment after arrival'],
    [/即期信用证/gi, 'L/C at sight'],
    [/信用证/gi, 'L/C'],
    [/全额预付|100%\s*预付/gi, '100% prepayment'],
    // 交期
    [/(?:收到|见|支付)\s*(?:定金|订金)\s*后\s*(\d+)\s*(?:个)?(?:工作日|天)\s*(?:内|之内)?/gi, 'within $1 days after receipt of deposit'],
    [/(\d+)\s*(?:个)?(?:工作日|天)\s*(?:内|之内)\s*(?:交货|发货|出货)?/gi, 'within $1 days'],
    [/(\d+)\s*(?:个)?(?:工作日|天)\s*(?:交货|发货|出货)/gi, '$1 days'],
    [/现货\s*[，,]?\s*(\d+)\s*(?:个)?(?:工作日|天)\s*(?:内)?\s*(?:发货|出货)?/gi, 'In stock, ship within $1 days'],
    [/现货供应|现货/gi, 'In stock'],
    [/(\d+)\s*(?:个)?月/gi, '$1 months'],
    [/(\d+)\s*年/gi, '$1 years'],
    // 数量与规格单位
    [/(\d+(?:\.\d+)?)\s*(?:台|辆|部)/g, '$1 units'],
    [/(\d+(?:\.\d+)?)\s*套/g, '$1 sets'],
    [/(\d+(?:\.\d+)?)\s*件/g, '$1 pcs'],
    [/(\d+(?:\.\d+)?)\s*吨/g, '$1 tons'],
    [/(\d+(?:\.\d+)?)\s*平方米/g, '$1 sqm'],
    [/(\d+(?:\.\d+)?)\s*立方米/g, '$1 cbm'],
    [/(\d+(?:\.\d+)?)\s*张/g, '$1 sheets'],
    [/(\d+(?:\.\d+)?)\s*根/g, '$1 pcs'],
    [/(\d+(?:\.\d+)?)\s*托/g, '$1 pallets'],
    [/(\d+(?:\.\d+)?)\s*箱/g, '$1 cartons'],
    [/(\d+(?:\.\d+)?)\s*卷/g, '$1 rolls'],
    [/(\d+(?:\.\d+)?)\s*米/g, '$1 m'],
    [/(\d+(?:\.\d+)?)\s*英尺/g, '$1 ft'],
    [/(\d+(?:\.\d+)?)\s*马力/g, '$1 HP'],
    [/(\d+(?:\.\d+)?)\s*升/g, '$1 L'],
    [/(\d+(?:\.\d+)?)\s*公里/g, '$1 km'],
    [/(\d+)\s*轴/g, '$1 axles'],
  ];

  /* #240：港口 / 城市单列一张表，**只增不改**。
   *
   * 为什么单列：纸面地名层（doc-sections.js 的 placeEnglish）只能查地名，不能查整张 TERMS。
   * 拿 TERMS 当地名词典，用户把「钢材」误填进目的港，纸面就会印 `Port of Destination: Steel Products`。
   * 这张表是 TERMS 的**子集**（下面的 TERMS 用 `...PLACES` 原样展开），键与值一个字都没搬动。
   */
  const PLACES = {
    拉各斯: 'Lagos',
    阿帕帕: 'Apapa',
    廷坎: 'Tin Can Island',
    特马: 'Tema',
    塔科拉迪: 'Takoradi',
    阿比让: 'Abidjan',
    科托努: 'Cotonou',
    洛美: 'Lomé',
    杜阿拉: 'Douala',
    达喀尔: 'Dakar',
    蒙巴萨: 'Mombasa',
    达累斯萨拉姆: 'Dar es Salaam',
    贝拉: 'Beira',
    马普托: 'Maputo',
    德班: 'Durban',
    开普敦: 'Cape Town',
    罗安达: 'Luanda',
    黑角: 'Pointe-Noire',
    利伯维尔: 'Libreville',
    吉布提: 'Djibouti',
    苏丹港: 'Port Sudan',
    亚丁: 'Aden',
    荷台达: 'Hodeidah',
    吉达: 'Jeddah',
    达曼: 'Dammam',
    利雅得: 'Riyadh',
    杰贝阿里: 'Jebel Ali',
    阿布扎比: 'Abu Dhabi',
    沙迦: 'Sharjah',
    多哈: 'Doha',
    马斯喀特: 'Muscat',
    苏哈尔: 'Sohar',
    亚喀巴: 'Aqaba',
    亚历山大: 'Alexandria',
    塞得港: 'Port Said',
    卡萨布兰卡: 'Casablanca',
    阿尔及尔: 'Algiers',
    的黎波里: 'Tripoli',
    卡拉奇: 'Karachi',
    卡西姆港: 'Port Qasim',
    孟买: 'Mumbai',
    钦奈: 'Chennai',
    蒙德拉: 'Mundra',
    吉大港: 'Chittagong',
    科伦坡: 'Colombo',
    马尼拉: 'Manila',
    宿务: 'Cebu',
    胡志明: 'Ho Chi Minh',
    海防: 'Hai Phong',
    岘港: 'Da Nang',
    曼谷: 'Bangkok',
    林查班: 'Laem Chabang',
    雅加达: 'Jakarta',
    泗水: 'Surabaya',
    巴淡: 'Batam',
    巴生港: 'Port Klang',
    槟城: 'Penang',
    仰光: 'Yangon',
    金边: 'Phnom Penh',
    西哈努克: 'Sihanoukville',
    悉尼: 'Sydney',
    墨尔本: 'Melbourne',
    弗里曼特尔: 'Fremantle',
    奥克兰: 'Auckland',
    圣彼得堡: 'St. Petersburg',
    新罗西斯克: 'Novorossiysk',
    海参崴: 'Vladivostok',
    伊斯坦布尔: 'Istanbul',
    梅尔辛: 'Mersin',
    盖姆利克: 'Gemlik',
    康斯坦察: 'Constanta',
    比雷埃夫斯: 'Piraeus',
    热那亚: 'Genoa',
    汉堡: 'Hamburg',
    鹿特丹: 'Rotterdam',
    安特卫普: 'Antwerp',
    费利克斯托: 'Felixstowe',
    纽约: 'New York',
    休斯顿: 'Houston',
    洛杉矶: 'Los Angeles',
    长滩: 'Long Beach',
    萨凡纳: 'Savannah',
    温哥华: 'Vancouver',
    蒙特利尔: 'Montreal',
    桑托斯: 'Santos',
    布宜诺斯艾利斯: 'Buenos Aires',
    卡亚俄: 'Callao',
    瓜亚基尔: 'Guayaquil',
    卡塔赫纳: 'Cartagena',
    韦拉克鲁斯: 'Veracruz',
    曼萨尼约: 'Manzanillo',
    哈瓦那: 'Havana',

  };

  const TERMS = {
    // ---------- 整车 / 挂车 ----------
    低平板半挂车: 'Low-bed Semi-trailer',
    低平板挂车: 'Low-bed Trailer',
    骨架半挂车: 'Skeleton Semi-trailer',
    仓栅半挂车: 'Stake Semi-trailer',
    栏板半挂车: 'Side-wall Semi-trailer',
    自卸半挂车: 'Dump Semi-trailer',
    平板半挂车: 'Flatbed Semi-trailer',
    厢式半挂车: 'Box Semi-trailer',
    罐式半挂车: 'Tanker Semi-trailer',
    集装箱半挂车: 'Container Semi-trailer',
    半挂车: 'Semi-trailer',
    全挂车: 'Full Trailer',
    挂车: 'Trailer',
    自卸汽车: 'Dump Truck',
    自卸车: 'Dump Truck',
    牵引汽车: 'Tractor Truck',
    牵引车: 'Tractor Truck',
    牵引头: 'Tractor Head',
    载货汽车: 'Cargo Truck',
    载货车: 'Cargo Truck',
    厢式货车: 'Box Truck',
    仓栅车: 'Stake Truck',
    栏板车: 'Side-wall Truck',
    平板车: 'Flatbed Truck',
    油罐车: 'Fuel Tanker',
    洒水车: 'Water Tanker',
    搅拌车: 'Concrete Mixer Truck',
    冷藏车: 'Refrigerated Truck',
    随车吊: 'Truck-mounted Crane',
    汽车吊: 'Truck Crane',
    清障车: 'Wrecker',
    消防车: 'Fire Truck',
    垃圾车: 'Garbage Truck',
    吸污车: 'Vacuum Truck',
    粉粒物料车: 'Bulk Powder Tanker',
    危化品运输车: 'Dangerous Goods Tanker',
    越野运输车: 'Off-road Transport Truck',
    自卸: 'Dump',
    重卡: 'Heavy Truck',
    中卡: 'Medium Truck',
    轻卡: 'Light Truck',
    矿卡: 'Mining Truck',
    宽体矿卡: 'Wide-body Mining Truck',

    // ---------- 工程机械 ----------
    随车起重机: 'Truck-mounted Crane',
    挖掘机: 'Excavator',
    装载机: 'Wheel Loader',
    叉车: 'Forklift',
    压路机: 'Road Roller',
    推土机: 'Bulldozer',
    平地机: 'Motor Grader',
    泵车: 'Concrete Pump Truck',
    起重机: 'Crane',
    混凝土搅拌站: 'Concrete Batching Plant',

    // ---------- 部件 / 配置 ----------
    排放标准: 'Emission standard',
    驱动形式: 'Drive type',
    变速箱: 'Gearbox',
    发动机: 'Engine',
    驾驶室: 'Cab',
    货箱: 'Cargo box',
    车厢: 'Cargo body',
    上装: 'Body',
    底盘: 'Chassis',
    车架: 'Frame',
    车桥: 'Axle',
    前桥: 'Front axle',
    后桥: 'Rear axle',
    轮减桥: 'Hub reduction axle',
    单减桥: 'Single reduction axle',
    轴距: 'Wheelbase',
    轮胎: 'Tyres',
    油箱: 'Fuel tank',
    油箱容量: 'Fuel tank capacity',
    钢板弹簧: 'Leaf spring',
    悬架: 'Suspension',
    气囊悬架: 'Airbag suspension',
    制动系统: 'Brake system',
    缓速器: 'Retarder',
    取力器: 'PTO',
    液压系统: 'Hydraulic system',
    液压油缸: 'Hydraulic cylinder',
    吊臂: 'Boom',
    支腿: 'Outrigger',
    钢丝绳: 'Wire rope',
    回转机构: 'Slewing mechanism',
    集装箱: 'Container',
    锁具: 'Twist lock',
    箱体: 'Tank body',
    罐体: 'Tank body',
    罐体容积: 'Tank capacity',
    保温层: 'Insulation layer',
    空调: 'A/C',
    暖风: 'Heater',
    卧铺: 'Sleeper',
    高顶: 'High roof',
    平顶: 'Flat roof',
    排半: 'Extended cab',
    双排: 'Crew cab',
    单排: 'Single cab',
    气囊座椅: 'Air suspension seat',
    中控锁: 'Central lock',
    电动车窗: 'Power window',
    倒车影像: 'Reversing camera',
    行车记录仪: 'Dash cam',
    导流罩: 'Wind deflector',
    侧防护: 'Side guard',
    后防护: 'Rear guard',
    备胎: 'Spare tyre',
    工具箱: 'Tool box',
    灭火器: 'Fire extinguisher',
    随车工具: 'On-board tools',
    说明书: 'Manual',
    合格证: 'Certificate of conformity',

    // ---------- 品牌 ----------
    中国重汽: 'SINOTRUK',
    重汽: 'SINOTRUK',
    陕汽: 'SHACMAN',
    一汽解放: 'FAW',
    解放: 'FAW',
    东风: 'Dongfeng',
    福田欧曼: 'Foton Auman',
    欧曼: 'Auman',
    大运: 'Dayun',
    红岩: 'Hongyan',
    江淮: 'JAC',
    徐工: 'XCMG',
    三一: 'SANY',
    中联重科: 'Zoomlion',
    柳工: 'LiuGong',
    龙工: 'Lonking',
    临工: 'SDLG',
    山推: 'Shantui',
    潍柴: 'Weichai',
    玉柴: 'Yuchai',
    康明斯: 'Cummins',
    法士特: 'Fast Gear',
    采埃孚: 'ZF',
    艾里逊: 'Allison',
    米其林: 'Michelin',
    玲珑: 'Linglong',
    三角: 'Triangle',
    双星: 'Double Star',
    豪沃: 'HOWO',
    德龙: 'Delong',
    斯太尔: 'Steyr',
    曼恩: 'MAN',
    奔驰: 'Mercedes-Benz',
    沃尔沃: 'Volvo',
    斯堪尼亚: 'Scania',

    // ---------- 车型属性 ----------
    国六: 'China VI',
    国五: 'China V',
    国四: 'China IV',
    欧六: 'Euro VI',
    欧五: 'Euro V',
    欧三: 'Euro III',
    左舵: 'LHD',
    右舵: 'RHD',
    单驱: '4x2',
    双驱: '6x4',
    三轴: '3-axle',
    四轴: '4-axle',
    两轴: '2-axle',
    自重: 'Curb weight',
    载重: 'Payload',
    总重: 'GVW',
    额定载重: 'Rated payload',
    最大爬坡: 'Max. gradeability',
    最高车速: 'Max. speed',
    转弯半径: 'Turning radius',
    接近角: 'Approach angle',
    离去角: 'Departure angle',
    最小离地间隙: 'Min. ground clearance',
    百公里油耗: 'Fuel consumption per 100 km',
    适配: 'Suitable for',
    适用于: 'Suitable for',
    可选装: 'Optional',
    标配: 'Standard',
    选配: 'Optional',
    全新: 'Brand new',
    二手: 'Used',
    翻新: 'Refurbished',
    拆车件: 'Used parts',

    // ---------- 颜色 ----------
    白色: 'White',
    黑色: 'Black',
    红色: 'Red',
    蓝色: 'Blue',
    黄色: 'Yellow',
    绿色: 'Green',
    银色: 'Silver',
    灰色: 'Grey',
    橙色: 'Orange',

    // ---------- 贸易条款 / 单证 ----------
    付款方式: 'Payment terms',
    交货期: 'Delivery time',
    报价有效期: 'Validity',
    贸易术语: 'Trade term',
    目的港: 'Destination',
    装运港: 'Port of loading',
    离岸价: 'FOB',
    到岸价: 'CIF',
    成本加运费: 'CFR',
    工厂交货: 'EXW',
    完税后交货: 'DDP',
    定金: 'deposit',
    订金: 'deposit',
     // 纸面上「尾款」的英文是 FINAL PAYMENT；旧稿里的「余款」也映射到同一个词，
     // 否则同一张单会出现 balance 与 FINAL PAYMENT 两种写法
     尾款: 'final payment',
     余款: 'final payment',
    预付款: 'prepayment',
    全额付款: 'full payment',
    电汇: 'T/T',
    海运: 'Sea freight',
    海运费: 'Sea freight',
    运费: 'Freight',
    保险费: 'Insurance',
    保险: 'Insurance',
    含运费: 'Freight included',
    不含运费: 'Freight excluded',
    含保险: 'Insurance included',
    不含保险: 'Insurance excluded',
    木箱包装: 'Wooden case packing',
    裸装: 'Nude packing',
    散装: 'In bulk',
    纸箱包装: 'Carton packing',
    托盘: 'Pallet',
    装箱单: 'Packing list',
    商业发票: 'Commercial invoice',
    原产地证: 'Certificate of origin',
    合同: 'Contract',
    形式发票: 'Proforma invoice',
    质保: 'Warranty',
    保修: 'Warranty',
    质保期: 'Warranty period',
    免费备件: 'Free spare parts',
    易损件: 'Wear parts',
    备件: 'Spare parts',
    技术支持: 'Technical support',
    安装指导: 'Installation guidance',
    调试: 'Commissioning',
    培训: 'Training',
    售后服务: 'After-sales service',
    售后: 'After-sales',
    交期: 'Lead time',
    生产周期: 'Production lead time',
    产地: 'Origin',
    品牌: 'Brand',
    型号: 'Model',
    规格: 'Specification',
    配置: 'Configuration',
    参数: 'Parameters',
    备注: 'Remarks',
    说明: 'Notes',
    数量: 'Quantity',
    单价: 'Unit price',
    金额: 'Amount',
    小计: 'Subtotal',
    合计: 'Total',
    折扣: 'Discount',
    税率: 'Tax rate',

    // ---------- 国家 / 地区 ----------
    尼日利亚: 'Nigeria',
    加纳: 'Ghana',
    肯尼亚: 'Kenya',
    坦桑尼亚: 'Tanzania',
    埃塞俄比亚: 'Ethiopia',
    乌干达: 'Uganda',
    赞比亚: 'Zambia',
    津巴布韦: 'Zimbabwe',
    莫桑比克: 'Mozambique',
    刚果金: 'DR Congo',
    刚果布: 'Congo',
    喀麦隆: 'Cameroon',
    科特迪瓦: 'Côte d’Ivoire',
    塞内加尔: 'Senegal',
    马里: 'Mali',
    布基纳法索: 'Burkina Faso',
    尼日尔: 'Niger',
    贝宁: 'Benin',
    多哥: 'Togo',
    几内亚: 'Guinea',
    塞拉利昂: 'Sierra Leone',
    利比里亚: 'Liberia',
    冈比亚: 'Gambia',
    毛里塔尼亚: 'Mauritania',
    苏丹: 'Sudan',
    南苏丹: 'South Sudan',
    埃及: 'Egypt',
    利比亚: 'Libya',
    阿尔及利亚: 'Algeria',
    摩洛哥: 'Morocco',
    突尼斯: 'Tunisia',
    南非: 'South Africa',
    安哥拉: 'Angola',
    纳米比亚: 'Namibia',
    博茨瓦纳: 'Botswana',
    沙特阿拉伯: 'Saudi Arabia',
    沙特: 'Saudi Arabia',
    阿联酋: 'UAE',
    迪拜: 'Dubai',
    卡塔尔: 'Qatar',
    科威特: 'Kuwait',
    阿曼: 'Oman',
    巴林: 'Bahrain',
    约旦: 'Jordan',
    伊拉克: 'Iraq',
    伊朗: 'Iran',
    巴基斯坦: 'Pakistan',
    印度: 'India',
    孟加拉: 'Bangladesh',
    斯里兰卡: 'Sri Lanka',
    缅甸: 'Myanmar',
    泰国: 'Thailand',
    越南: 'Vietnam',
    柬埔寨: 'Cambodia',
    老挝: 'Laos',
    马来西亚: 'Malaysia',
    印度尼西亚: 'Indonesia',
    印尼: 'Indonesia',
    菲律宾: 'Philippines',
    新加坡: 'Singapore',
    俄罗斯: 'Russia',
    哈萨克斯坦: 'Kazakhstan',
    乌兹别克斯坦: 'Uzbekistan',
    吉尔吉斯斯坦: 'Kyrgyzstan',
    塔吉克斯坦: 'Tajikistan',
    土库曼斯坦: 'Turkmenistan',
    蒙古: 'Mongolia',
    澳大利亚: 'Australia',
    新西兰: 'New Zealand',
    秘鲁: 'Peru',
    智利: 'Chile',
    哥伦比亚: 'Colombia',
    厄瓜多尔: 'Ecuador',
    玻利维亚: 'Bolivia',
    巴西: 'Brazil',
    阿根廷: 'Argentina',
    墨西哥: 'Mexico',
    巴拿马: 'Panama',
    危地马拉: 'Guatemala',
    洪都拉斯: 'Honduras',
    多米尼加: 'Dominican Republic',
    海地: 'Haiti',
    牙买加: 'Jamaica',
    苏里南: 'Suriname',
    圭亚那: 'Guyana',
    美国: 'USA',
    加拿大: 'Canada',
    德国: 'Germany',
    法国: 'France',
    英国: 'UK',
    荷兰: 'Netherlands',
    比利时: 'Belgium',
    西班牙: 'Spain',
    意大利: 'Italy',
    波兰: 'Poland',
    罗马尼亚: 'Romania',
    保加利亚: 'Bulgaria',
    希腊: 'Greece',
    土耳其: 'Turkey',
    乌克兰: 'Ukraine',
    塞尔维亚: 'Serbia',

    // ---------- 港口 / 城市 ----------
    /* #240：港口 / 城市整段来自 PLACES（键、值、顺序逐字未改），纸面地名层查的就是这张表 */
    ...PLACES,
    // ---------- 钢材 / 建材 / 厢房（产品明细通用后补的词） ----------
    钢材: 'Steel Products',
    热轧钢板: 'Hot-rolled Steel Plate',
    冷轧钢板: 'Cold-rolled Steel Plate',
    镀锌钢板: 'Galvanized Steel Sheet',
    钢板: 'Steel Plate',
    钢卷: 'Steel Coil',
    螺纹钢: 'Rebar',
    圆钢: 'Round Bar',
    角钢: 'Angle Steel',
    槽钢: 'Channel Steel',
    工字钢: 'I-beam',
    方管: 'Square Tube',
    焊管: 'Welded Pipe',
    无缝管: 'Seamless Pipe',
    厚度: 'Thickness',
    宽度: 'Width',
    长度: 'Length',
    材质: 'Material',
    镀锌: 'Galvanized',
    彩涂: 'Color-coated',
    活动厢房: 'Prefab Container House',
    集装箱房: 'Container House',
    彩钢板: 'Color Steel Sandwich Panel',
    夹芯板: 'Sandwich Panel',
    岩棉: 'Rock Wool',
    聚氨酯: 'Polyurethane',
    含门窗: 'With doors and windows',
    平方米: 'SQM',
    立方米: 'CBM',

    // ---------- 公司 / 地址 ----------
    工程机械: 'Construction Machinery',
    经济开发区: 'Economic Development Zone',
    工业园区: 'Industrial Park',
    高新区: 'High-tech Zone',
    开发区: 'Development Zone',
    街道: 'Sub-district',
    大道: 'Avenue',
    有限公司: 'Co., Ltd.',
    进出口: 'Import & Export',
    国际贸易部: 'International Trade Dept.',
    国际业务部: 'International Business Dept.',
    销售部: 'Sales Dept.',
    采购部: 'Purchasing Dept.',
    国际贸易: 'International Trade',
    万驰: 'Wanchi',
    贸易: 'Trading',
    集团: 'Group',
    机械: 'Machinery',
    重工: 'Heavy Industry',
    实业: 'Industrial',
    科技: 'Technology',

    // ---------- 国内 ----------
    中国: 'China',
    山东: 'Shandong',
    济南: 'Jinan',
    济宁: 'Jining',
    青岛: 'Qingdao',
    烟台: 'Yantai',
    天津: 'Tianjin',
    上海: 'Shanghai',
    连云港: 'Lianyungang',
    日照: 'Rizhao',
    深圳: 'Shenzhen',
    广州: 'Guangzhou',
    宁波: 'Ningbo',
    厦门: 'Xiamen',
    大连: 'Dalian',
    香港: 'Hong Kong',
  };

  /*
   * 机器译文缓存：**只放内存**。
   * 权威副本在主进程 userData/translate-cache（按 文本+目标语言 哈希），
   * 这里再存一份 localStorage 大对象既会把命名空间搅浑，也会顶爆配额。
   * 老版本把缓存存在 yanjie:translate:machine:v1 这个裸键里——首次加载搬进内存后删掉，
   * 不重复翻译就等于不重复花额度。
   */
  const LEGACY_MACHINE_KEY = 'yanjie:translate:machine:v1';
  /* 预览支持的语种。zh 直出原文，不译。 */
  const LANGS = ['zh', 'en', 'es', 'fr', 'ru', 'ar'];
  /*
   * 缓存分两层：语言 → 原文 → 译文。
   * 之前是一个扁平 map 只服务英文；#117 放开四语后如果还共用一个桶，
   * 西语译文会被俄语请求当成「这句已经翻过」直接返回——同一个原文 key，
   * 结果就是一张俄语单里混进西语。所以必须按目标语言分开。
   */
  let machine = {};
  function bucket(lang) {
    const key = LANGS.includes(lang) ? lang : 'en';
    if (!machine[key]) machine[key] = {};
    return machine[key];
  }
  bucket('en');
  try {
    const legacy = window.localStorage.getItem(LEGACY_MACHINE_KEY);
    if (legacy) {
      const parsed = JSON.parse(legacy) || {};
      /* 老缓存只有英文一条线，整包并进 en 桶，不丢已花的额度 */
      Object.assign(machine.en, parsed);
      window.localStorage.removeItem(LEGACY_MACHINE_KEY);
    }
  } catch {
    /* 读坏就当没有缓存 */
  }
  /* 统计：给断言与排障用，不参与业务 */
  const tStats = { requested: 0, fromServer: 0, failed: 0, rounds: 0 };
  const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/;
  const CJK_RUN_RE = /[\u3400-\u4dbf\u4e00-\u9fff]+/g;

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // 最长优先：正则交替按书写顺序命中，先放长词才不会把「低平板半挂车」拆成「挂车」。
  const TERM_KEYS = Object.keys(TERMS).sort((a, b) => b.length - a.length);
  const TERM_PATTERN = new RegExp(TERM_KEYS.map(escapeRegExp).join('|'), 'g');

  function tidy(text) {
    return String(text)
      .replace(/…+/g, '...')
      .replace(/[，、]/g, ', ')
      .replace(/[。]/g, '. ')
      .replace(/[；]/g, '; ')
      .replace(/[：]/g, ': ')
      .replace(/[（]/g, ' (')
      .replace(/[）]/g, ') ')
      .replace(/[《]/g, '"')
      .replace(/[》]/g, '"')
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/[！]/g, '! ')
      .replace(/[？]/g, '? ')
      .replace(/\s+([,.;:!?])/g, '$1')
      .replace(/([A-Za-z])\s+\/(?=[A-Za-z])/g, '$1 / ')
      .replace(/([a-z])(?=[A-Z])/g, '$1 ')
      .replace(/\s{2,}/g, ' ')
      .replace(/\(\s+/g, '(')
      .replace(/\s+\)/g, ')')
      .replace(/^[\s,.;:]+/, '')
      .replace(/\s+$/, '')
      .trim();
  }

  /**
   * 取词。
   *   translate(text)          英文：本地术语表（确定性、零网络）——老调用点保持不变
   *   translate(text, 'es')    其余语种：只返回**已经取到的机译缓存**，没有就给空串。
   *
   * 为什么不给非英文语种做本地兜底：术语表只有中→英一份，
   * 拿英文冒充西语等于印错语言，而且中文残留计数（CJK）也抓不到它。
   * 取不到就返回空串，由调用方明确回退原文并计入「N 处未翻译」。
   */
  function translate(value, lang = 'en') {
    const source = typeof value === 'string' ? value : value == null ? '' : String(value);
    if (!source.trim()) return '';
    if (lang && lang !== 'en') return bucket(lang)[source.trim()] || '';
    if (!CJK_RE.test(source)) return source.trim();
    const cached = bucket('en')[source.trim()];
    if (cached) return cached;

    let text = source;
    for (const [pattern, replacement] of PHRASE_RULES) {
      text = text.replace(pattern, replacement);
    }
    text = applyTerms(text);
    text = tidy(text);
    if (text && /^[a-z]/.test(text)) text = text.charAt(0).toUpperCase() + text.slice(1);
    return text;
  }

  // 逐个术语替换并用哨兵标记边界，避免「陕汽德龙」粘成「SHACMANDelong」。
  function applyTerms(text) {
    let out = '';
    let lastIndex = 0;
    let match;
    TERM_PATTERN.lastIndex = 0;
    while ((match = TERM_PATTERN.exec(text))) {
      out += text.slice(lastIndex, match.index);
      out += `${TERMS[match[0]] || match[0]}\u0001`;
      lastIndex = match.index + match[0].length;
    }
    out += text.slice(lastIndex);
    return out.replace(/\u0001/g, ' ');
  }

  function hasCjk(value) {
    return typeof value === 'string' && CJK_RE.test(value);
  }

  /** 返回仍然残留的中文片段（去重），用于界面提示「还有几处没翻译」。 */
  function untranslated(value) {
    if (typeof value !== 'string' || !value) return [];
    const runs = value.match(CJK_RUN_RE) || [];
    return Array.from(new Set(runs.map((run) => run.trim()).filter(Boolean)));
  }


  let prefetchTimer = null;
  /* 待翻池：key = 语言+原文，value = 语言 */
  let prefetchPending = new Map();
  /*
   * #123③ blocked 判定重写。原来只有一个 blockedLangs 集合，加进去的条件是
   * `failed && !changed`，两个方向都错：
   *   · 漏报：整批返回空 translations（通道 ok:false / provider 静默空包）时
   *     failed=0、changed=0，一个字都不加——纸面印着中文，blocked() 却返回 []。
   *   · 误报且不可恢复：某批每条译文都不可用（原文本身没中文、或 provider 原样返回）
   *     也会把整条语言钉死；钉死后 prefetch 里的 `if (blockedLangs.has(target)) continue`
   *     让这条语言本会话内再也不会重试，用户把 Key 修好了也不自愈。
   *
   * 现在分两层，含义各自明确：
   *   blockedAt  —— 通道级失败（抛错 / ok:false / 整批一条译文都没返回），带时间戳，
   *                 冷却 BLOCK_RETRY_MS 后允许重探一次，不再永久拉黑。
   *   unresolved —— 该语种「请求过、但至今没有可用译文」的原文集合。纸面此刻印的就是
   *                 这些原文，所以它非空就等于「真的降级成原文了」，必须如实报出来；
   *                 收到可用译文立刻移除，因此是自愈的，不是一次性快照。
   */
  const BLOCK_RETRY_MS = 30000;
  const blockedAt = new Map();
  const blockedReason = new Map();
  const unresolved = new Map();
  /* #129 在途集合：已经发出去、还没回来的原文。
   * 有了它才能把「已提交、等回话」与「压根没提交」分开——原来两者在界面上
   * 是同一句话「已提交翻译，回来后自动替换」，而四语根本没有入队路径（见 prefetch 注释）。 */
  const inflight = new Map();
  /* 曾经真的进过队列的原文。用来区分「提交过但没取到」与「压根没提交」，
   * 界面不该把后一种说成「已提交翻译，回来后自动替换」。 */
  const submitted = new Map();
  /* 调用方声明「纸面不印原文」的句子：排了队但不记债，回包时也不许补记。
   * 少了这一层，回包那段 `else pendingSet.add(source)` 会把它重新记回来，收窄形同虚设。 */
  const silent = new Map();

  function submittedOf(lang) {
    if (!submitted.has(lang)) submitted.set(lang, new Set());
    return submitted.get(lang);
  }
  function silentOf(lang) {
    if (!silent.has(lang)) silent.set(lang, new Set());
    return silent.get(lang);
  }
  function unresolvedOf(lang) {
    if (!unresolved.has(lang)) unresolved.set(lang, new Set());
    return unresolved.get(lang);
  }
  function inflightOf(lang) {
    if (!inflight.has(lang)) inflight.set(lang, new Set());
    return inflight.get(lang);
  }
  function markBlocked(lang, reason) {
    blockedAt.set(lang, Date.now());
    blockedReason.set(lang, reason);
  }
  function inCooldown(lang) {
    const at = blockedAt.get(lang);
    return !!at && Date.now() - at < BLOCK_RETRY_MS;
  }
  /* 老调用点仍写 blockedLangs.has/.add/.delete，这里保持同名同义（has 改成冷却判定） */
  const blockedLangs = {
    has: (lang) => inCooldown(lang),
    add: (lang) => markBlocked(lang, 'channel'),
    delete: (lang) => { blockedAt.delete(lang); blockedReason.delete(lang); },
  };
  let prefetchCallback = null;
  let prefetchRounds = 0;
  let prefetchRetryTimer = null;

  /*
   * 不再往 localStorage 写：持久化由主进程的磁盘缓存负责。
   * 留这个函数是因为调用点还在，语义改成「内存已更新」。
   */
  function saveMachine() {
    /* 内存即缓存；磁盘那份在主进程写好了 */
  }

  /**
   * 这段文字是怎么来的——界面和断言要能分清，别把没翻的当已翻。
   *   literal  本来就是目标语言，直出
   *   glossary 术语表命中（确定性、已审定）
   *   model    模型/在线翻译（需人工过目，尤其条款类）
   *   fallback 还没翻出来，原文照发（继续计入「N 处未翻译」）
   */
  function sourceOf(value, lang = 'en') {
    const source = typeof value === 'string' ? value : value == null ? '' : String(value);
    if (!source.trim()) return 'empty';
    if (!CJK_RE.test(source)) return 'literal';
    if (lang !== 'en') return bucket(lang)[source.trim()] ? 'model' : 'fallback';
    if (bucket('en')[source.trim()]) return 'model';
    const glossary = translate(source);
    return CJK_RE.test(glossary) ? 'fallback' : 'glossary';
  }

  /**
   * 把术语表翻不干净的中文交给在线翻译，翻完回调重绘。
   * 只提交「含中文且不在缓存里」的句子，避免每次输入都打网络。
   *
   * lang：目标语种。英文走「术语表优先」——术语表能翻干净的就不打网络；
   * 其余语种（es/fr/ru/ar）术语表帮不上忙，含中文就整句提交。
   * 待翻池按「语言 + 原文」存，四语各排各的队（IPC 的目标语言是整批统一参数）。
   */
  function prefetch(texts, onUpdated, lang = 'en', opts = {}) {
    if (!window.desktop || typeof window.desktop.translateTexts !== 'function') return Promise.resolve({ skipped: true });
    const target = LANGS.includes(lang) ? lang : 'en';
    if (target === 'zh') return Promise.resolve({ skipped: true });
    const dict = bucket(target);
    /*
     * #129 printsRaw：这句原文到底会不会被印到纸面上。
     *
     * 原来的记债是无条件的「一进队就记」，于是把两种情况混成一种：
     *   · 纸面确实退回原文（货描没能翻出来）——必须报；
     *   · 纸面走的是六语词表/本地术语表，压根不印原文——不该报。
     * 后一种一旦记债，blocked() 就会把「只是排了个队」说成「纸面降级」，
     * 西语单的误报就是这么来的。
     *
     * 判断权交给调用方：它知道自己那段文字最终走哪条取词路径。不传时按 true
     * 处理，保持既有调用点（quote.js 只排货描，货描一定印在纸上）语义不变。
     */
    const printsRaw = (text) => (typeof opts.printsRaw === 'function' ? opts.printsRaw(text) !== false : opts.printsRaw !== false);
    for (const value of texts || []) {
      if (typeof value !== 'string') continue;
      const text = value.trim();
      if (!text || !CJK_RE.test(text) || dict[text]) continue;
      if (target === 'en') {
        const glossary = translate(text, 'en');
        if (!CJK_RE.test(glossary)) continue;
      }
      /* 冷却期内不再排队；过了冷却自动重探（原来一旦失败就永久拉黑，不自愈） */
      if (blockedLangs.has(target)) continue;
      const key = `${target}\u0000${text}`;
      if (!prefetchPending.has(key)) prefetchPending.set(key, target);
      /* 只有「纸面会印原文」的句子才记债；排了队但不印的不记 */
      if (printsRaw(text)) {
        unresolvedOf(target).add(text);
        silentOf(target).delete(text);
      } else {
        silentOf(target).add(text);
      }
    }
    if (!prefetchPending.size) return Promise.resolve({ skipped: true });
    prefetchCallback = onUpdated || prefetchCallback;
    if (prefetchTimer) return Promise.resolve({ queued: true });
    return new Promise((resolve) => {
      prefetchTimer = window.setTimeout(async () => {
        const entries = Array.from(prefetchPending.entries());
        const batchTarget = entries[0][1];
        // 一次多带几条：整张单的自由文本通常 4–8 段，批量太小会一轮轮挤牙膏
        const batchKeys = entries.filter(([, t]) => t === batchTarget).slice(0, 6).map(([k]) => k);
        const batch = batchKeys.map((k) => k.slice(batchTarget.length + 1));
        for (const k of batchKeys) prefetchPending.delete(k);
        /* 发出去了 = 在途，界面上应显示「已提交、等回话」，不是「未提交」 */
        const flight = inflightOf(batchTarget);
        const sent = submittedOf(batchTarget);
        for (const source of batch) {
          flight.add(source);
          sent.add(source); /* 留痕：这条真的提交过 */
        }
        prefetchTimer = null;
        try {
          tStats.requested += batch.length;
          const result = await window.desktop.translateTexts(batch, batchTarget);
          const dict2 = bucket(batchTarget);
          const translations = (result && result.translations) || {};
          let changed = 0;
          let failed = 0;
          /*
           * #129 按「提交的那一批」记账，不按 provider 回来的键记账。
           * 原来遍历的是返回对象：provider 少回 4 条时，这 4 条既不计 changed
           * 也不计 failed，于是 requested 恒大于 fromServer + failed，
           * 而 stats().failed 显示 0——账面一片正常，实际有 4 条没译。
           */
          for (const source of batch) {
            const value = translations[source];
            if (value && value !== source && !CJK_RE.test(value)) {
              dict2[source] = value;
              changed += 1;
            } else {
              failed += 1;
            }
          }
          tStats.fromServer += changed;
          tStats.failed += failed;
          if (changed) saveMachine();
          if (changed && typeof prefetchCallback === 'function') prefetchCallback();
          /*
           * 逐条记账，不再用 `failed && !changed` 一把判整条语言：
           *   · 拿到可用译文的，从「未解」里删掉；
           *   · 没拿到的留在里面——纸面此刻印的就是这句原文。
           * 通道级失败只认「整批一条都没返回」（ok:false 或静默空包），那种才进冷却；
           * 只要有译文落地就解除冷却，Key 修好后能自愈。
           */
          const pendingSet = unresolvedOf(batchTarget);
          const quiet = silentOf(batchTarget);
          for (const source of batch) {
            if (dict2[source]) pendingSet.delete(source);
            else if (!quiet.has(source)) pendingSet.add(source);
            flight.delete(source); /* 回来了，不再是在途 */
          }
          /* 「整批一条都没返回」要按提交的那批数，不能按返回对象的键数：
           * provider 回了别的批次/多余的键时，后者会让我们误以为这批有响应。
           *
           * #133 失败路径实测（通道全挂）还揪出更硬的一类：translateTexts 对译不出来的
           * 句子**会照样把键写上、值为 null**，于是「键存在」骗过了原判据 —— served 恒等于
           * batch.length，markBlocked 从不触发，冷却永不生效。叠加 2 秒一次的补扫
           * （startQuoteSweep），同一批中文被无界重投：实测 90 秒内 requested 从 3 涨到 93，
           * 而纸面一直印着原文还报 ok。判据改成「真的回来了可用文本」才算有响应：
           * 值为非空字符串；null / '' / 缺键一律算这条没回来。 */
          const served = batch.filter((s) => {
            const value = translations[s];
            return typeof value === 'string' && value.trim() !== '';
          }).length;
          if (!served) markBlocked(batchTarget, (result && result.ok === false) ? 'refused' : 'empty');
          if (changed) blockedLangs.delete(batchTarget);
          /* 还有别的语言在等，就接着跑下一批 */
          if (prefetchPending.size && prefetchRounds < 8 && !prefetchRetryTimer) {
            prefetchRounds += 1;
            prefetchRetryTimer = window.setTimeout(() => {
              prefetchRetryTimer = null;
              const again = Array.from(prefetchPending.entries());
              if (!again.length) return;
              const nextLang = again[0][1];
              const nextTexts = again.filter(([, t]) => t === nextLang).map(([k]) => k.slice(nextLang.length + 1));
              prefetch(nextTexts, prefetchCallback, nextLang);
            }, 60);
          }
          resolve({ translated: changed, failed, lang: batchTarget, error: result?.error || '' });
        } catch (error) {
          /* 抛错 = 通道级失败；这批原文仍没译文，留在「未解」里照实报。
           * #129 抛错也必须计入 failed：requested 在上面的 try 里已经加过，
           * 这里不记的话 requested = fromServer + failed 同样不成立（原来就是 6/0/0）。 */
          tStats.failed += batch.length;
          const quietOnThrow = silentOf(batchTarget);
          for (const source of batch) {
            if (!quietOnThrow.has(source)) unresolvedOf(batchTarget).add(source);
            inflightOf(batchTarget).delete(source);
          }
          markBlocked(batchTarget, 'threw');
          resolve({ translated: false, lang: batchTarget, error: error && error.message });
        }
      }, 500);
    });
  }

  return {
    translate,
    prefetch,
    sourceOf,
    stats: () => ({ ...tStats }),
    machineSize: (lang = 'en') => Object.keys(bucket(lang)).length,
    machineEntries: (lang = 'en') => ({ ...bucket(lang) }),
    cached: (text, lang) => (typeof text === 'string' && text.trim() ? bucket(lang || 'en')[text.trim()] || '' : ''),
    /*
     * blocked()：这条语言此刻「纸面上是否还有印成原文的东西」。
     * = 通道级失败（冷却中）∪ 仍未拿到可用译文的原文集合。
     * 语义从「通道坏了」放宽成「纸面降级了」——宁可多报，不许静默。
     */
    blocked: () => {
      const out = new Set();
      for (const lang of LANGS) {
        if (inCooldown(lang)) out.add(lang);
        const set = unresolved.get(lang);
        if (set && set.size) out.add(lang);
      }
      return Array.from(out);
    },
    /* 被报的原因：threw / refused / empty / channel；空串表示只是还差原文（未解） */
    blockedReason: (lang) => blockedReason.get(lang) || '',
    unresolvedTexts: (lang) => Array.from(unresolved.get(lang) || []),
    /*
     * #129 blockedDetail(lang)：把「纸面此刻为什么印着原文」拆成四态，
     * 界面据此说话，别把没提交过的队说成「已提交、等回话」。
     *
     *   channel      通道级失败（冷却中）：去查设置里的翻译 Key
     *   pending      已提交、等回话：在途或排队中，等即可
     *   unsubmitted  纸面印着原文，但这句压根没进过队列（备注类字段就是这一态）
     *   returned     提交过、provider 没给可用译文：这批确实回来了但没用
     *   ok           纸面没有印原文的东西
     *
     * 参数：
     *   lang    记债用的语种。**必须传纸面实际取词的桶**，见 paperBucket()。
     *   printed 可选，纸面此刻印着原文的那几句（界面自己扫 DOM 得到）。传了就逐条判，
     *           不传退回模块内账本。
     * 返回 items[] 每条形如 { text, status: inflight|queued|failed|neverSubmitted }，
     * 界面据此说人话；state 是这批的整体结论。
     *
     * 判定顺序：channel > pending > unsubmitted > returned > ok。
     * 既有 blocked() / blockedReason() / unresolvedTexts() 签名与语义保持不变。
     */
    blockedDetail: (lang = 'en', printed = null) => {
      const target = LANGS.includes(lang) ? lang : 'en';
      const unsolved = Array.from(unresolved.get(target) || []);
      const flying = new Set(inflight.get(target) || []);
      const queuedSet = new Set();
      for (const [k, t] of prefetchPending.entries()) {
        if (t === target) queuedSet.add(k.slice(target.length + 1));
      }
      const sent = submitted.get(target) || new Set();
      const dict = bucket(target);
      /*
       * printed：纸面此刻真的印着原文的那几句（界面自己的 CJK 扫描结果）。
       * 不传就退回「模块自己记的债」。必须允许传，是因为**最要紧的那一类中文
       * 根本不经过 prefetch**——备注、付款方式、交货期这些字段从来没有入队路径，
       * 模块里一条记录都没有；只查模块内账本会把它们报成 ok，等于又骗一次。
       */
      const source = Array.isArray(printed) && printed.length ? printed : unsolved;
      const items = [];
      const seen = new Set();
      for (const value of source) {
        const text = String(value == null ? '' : value).trim();
        if (!text || seen.has(text)) continue;
        seen.add(text);
        let status = 'neverSubmitted';
        /* 译文已经在桶里、纸面却还印中文 = 没重画，不是翻译没回来（#123 那一类） */
        if (dict[text]) status = 'translated';
        else if (flying.has(text)) status = 'inflight';
        else if (queuedSet.has(text)) status = 'queued';
        else if (sent.has(text)) status = 'failed';
        items.push({ text, status });
      }
      const cooling = inCooldown(target);
      const pendingItems = items.filter((i) => i.status === 'inflight' || i.status === 'queued');
      const neverSubmitted = items.filter((i) => i.status === 'neverSubmitted');
      const failedItems = items.filter((i) => i.status === 'failed');
      const staleItems = items.filter((i) => i.status === 'translated');
      let state = 'ok';
      if (cooling) state = 'channel';
      else if (pendingItems.length) state = 'pending';
      else if (neverSubmitted.length) state = 'unsubmitted';
      else if (failedItems.length) state = 'returned';
      else if (staleItems.length) state = 'stale';
      return {
        lang: target,
        state,
        reason: blockedReason.get(target) || '',
        cooldownMs: cooling ? Math.max(0, BLOCK_RETRY_MS - (Date.now() - (blockedAt.get(target) || 0))) : 0,
        items,
        counts: { pending: pendingItems.length, failed: failedItems.length, neverSubmitted: neverSubmitted.length, stale: staleItems.length },
        inflight: Array.from(flying),
        queued: Array.from(queuedSet),
        unresolved: unsolved,
        neverSubmitted: neverSubmitted.map((i) => i.text),
        submittedCount: sent.size,
      };
    },
    /*
     * #129 paperBucket(lang, itemDescTranslate)：这张纸的自由文本实际从哪个桶取词。
     *
     * prefetch 的「未解」是按**入队语种**记的，而纸面印的是**取词桶**里的东西。
     * 两者在四语下不是同一个：itemDescTranslate 关闭（默认）时，es/fr/ru/ar 纸面
     * 的商品名与规格走 tr(raw,'en')，即读 en 桶（见 quote.js itemText）；
     * 打开时才读各自语言的桶。表头/词表不经过 prefetch，不在此列。
     *
     * 因此界面查状态必须用这个返回值当参数，不能直接拿预览语种去查，
     * 否则西语单纸面印着中文、blockedDetail('es') 却是 ok——又是一次「看着正常」。
     */
    paperBucket: (lang, itemDescTranslate) => {
      const target = LANGS.includes(lang) ? lang : 'en';
      if (target === 'zh') return 'zh';
      return itemDescTranslate ? target : 'en';
    },
    LANGS,
    hasCjk,
    untranslated,
    terms: TERMS,
    places: PLACES,
    rules: PHRASE_RULES,
  };
});
