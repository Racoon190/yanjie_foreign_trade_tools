/* 国家 / 港口 / 货币 / 单位 数据源。
 * 只作为「输入提示」用：所有字段都允许直接手填，选不到就自己输入，不会被数据表限制。
 * 港口按国家挂：选定国家后港口列表切换到该国常用港，避免全球几千个港口里翻。
 */
(function () {
  'use strict';

  // [ISO2, English, 中文, [常用港口]]
  //
  // 内陆国（无海港）的候选写法：#189 起统一成「过境海港 + 内陆清关点」两类并列。
  //   过境海港：写实际出海口，括注 (transit)；
  //   内陆清关点：首都/主要城市的 ICD 或干港，括注 ICD，或按通道写 (rail) / (river)。
  // 后缀只用现有四种（transit / rail / river / ICD），不发明新的。
  // 铁律：**只加不删、不改名**——老草稿里存的是字符串，删一条就等于把用户历史单打空。
  // 拿不准的港口不写（宁可少一条），未写入的国家记在 audit/run189/RECEIPT-189.md。
  const RAW = [
    ['CN', 'China', '中国', ['Qingdao', 'Tianjin', 'Shanghai', 'Ningbo', 'Shenzhen', 'Guangzhou', 'Xiamen', 'Lianyungang', 'Yantai', 'Rizhao', 'Dalian']],
    ['HK', 'Hong Kong', '中国香港', ['Hong Kong']],
    ['TW', 'Taiwan', '中国台湾', ['Kaohsiung', 'Keelung', 'Taichung']],
    ['AE', 'United Arab Emirates', '阿联酋', ['Jebel Ali', 'Abu Dhabi', 'Sharjah', 'Khalifa Port']],
    ['SA', 'Saudi Arabia', '沙特阿拉伯', ['Jeddah', 'Dammam', 'Riyadh Dry Port', 'Yanbu']],
    ['QA', 'Qatar', '卡塔尔', ['Hamad Port', 'Doha']],
    ['KW', 'Kuwait', '科威特', ['Shuwaikh', 'Shuaiba', 'Doha Port (Kuwait)']],
    ['OM', 'Oman', '阿曼', ['Sohar', 'Muscat', 'Salalah', 'Duqm']],
    ['BH', 'Bahrain', '巴林', ['Khalifa Bin Salman', 'Manama']],
    ['IQ', 'Iraq', '伊拉克', ['Umm Qasr', 'Basra']],
    ['IR', 'Iran', '伊朗', ['Bandar Abbas', 'Bushehr', 'Chabahar']],
    ['JO', 'Jordan', '约旦', ['Aqaba']],
    ['LB', 'Lebanon', '黎巴嫩', ['Beirut', 'Tripoli']],
    ['SY', 'Syria', '叙利亚', ['Latakia', 'Tartus']],
    ['YE', 'Yemen', '也门', ['Aden', 'Hodeidah']],
    ['IL', 'Israel', '以色列', ['Ashdod', 'Haifa']],
    ['TR', 'Turkey', '土耳其', ['Istanbul', 'Mersin', 'Izmir', 'Gemlik']],
    ['EG', 'Egypt', '埃及', ['Alexandria', 'Port Said', 'Damietta', 'Sokhna', 'Adabiya']],
    ['LY', 'Libya', '利比亚', ['Misrata', 'Tripoli', 'Benghazi', 'Khoms']],
    ['TN', 'Tunisia', '突尼斯', ['Tunis', 'Rades', 'Sfax', 'Sousse']],
    ['DZ', 'Algeria', '阿尔及利亚', ['Algiers', 'Oran', 'Skikda', 'Bejaia', 'Annaba']],
    ['MA', 'Morocco', '摩洛哥', ['Casablanca', 'Tanger Med', 'Agadir']],
    ['SD', 'Sudan', '苏丹', ['Port Sudan']],
    ['ET', 'Ethiopia', '埃塞俄比亚', ['Djibouti (transit)', 'Berbera (transit)', 'Modjo ICD', 'Kality ICD']],
    ['DJ', 'Djibouti', '吉布提', ['Djibouti', 'Doraleh']],
    ['SO', 'Somalia', '索马里', ['Mogadishu', 'Berbera', 'Bosaso']],
    ['KE', 'Kenya', '肯尼亚', ['Mombasa', 'Nairobi ICD']],
    ['TZ', 'Tanzania', '坦桑尼亚', ['Dar es Salaam', 'Tanga', 'Zanzibar']],
    ['UG', 'Uganda', '乌干达', ['Mombasa (transit)', 'Kampala ICD', 'Dar es Salaam (transit)']],
    ['RW', 'Rwanda', '卢旺达', ['Dar es Salaam (transit)', 'Kigali ICD']],
    ['BI', 'Burundi', '布隆迪', ['Dar es Salaam (transit)']],
    ['SS', 'South Sudan', '南苏丹', ['Mombasa (transit)']],
    ['ZM', 'Zambia', '赞比亚', ['Dar es Salaam (transit)', 'Beira (transit)', 'Walvis Bay (transit)', 'Durban (transit)']],
    ['ZW', 'Zimbabwe', '津巴布韦', ['Beira (transit)', 'Durban (transit)', 'Maputo (transit)']],
    ['MW', 'Malawi', '马拉维', ['Beira (transit)', 'Dar es Salaam (transit)', 'Nacala (transit)']],
    ['MZ', 'Mozambique', '莫桑比克', ['Maputo', 'Beira', 'Nacala']],
    ['ZA', 'South Africa', '南非', ['Durban', 'Cape Town', 'Port Elizabeth', 'Richards Bay', 'Johannesburg ICD']],
    ['NA', 'Namibia', '纳米比亚', ['Walvis Bay', 'Luderitz']],
    ['BW', 'Botswana', '博茨瓦纳', ['Durban (transit)', 'Walvis Bay (transit)']],
    ['AO', 'Angola', '安哥拉', ['Luanda', 'Lobito', 'Namibe']],
    ['CD', 'DR Congo', '刚果（金）', ['Matadi', 'Kinshasa ICD', 'Boma']],
    ['CG', 'Congo', '刚果（布）', ['Pointe-Noire', 'Brazzaville']],
    ['GA', 'Gabon', '加蓬', ['Libreville', 'Owendo', 'Port Gentil']],
    ['CM', 'Cameroon', '喀麦隆', ['Douala', 'Kribi']],
    ['NG', 'Nigeria', '尼日利亚', ['Lagos (Apapa)', 'Tin Can Island', 'Onne', 'Port Harcourt', 'Calabar']],
    ['GH', 'Ghana', '加纳', ['Tema', 'Takoradi']],
    ['CI', "Côte d'Ivoire", '科特迪瓦', ['Abidjan', 'San Pedro']],
    ['SN', 'Senegal', '塞内加尔', ['Dakar']],
    ['ML', 'Mali', '马里', ['Dakar (transit)', 'Abidjan (transit)', 'Conakry (transit)']],
    ['BF', 'Burkina Faso', '布基纳法索', ['Tema (transit)', 'Abidjan (transit)', 'Lome (transit)']],
    ['NE', 'Niger', '尼日尔', ['Cotonou (transit)', 'Lome (transit)', 'Abidjan (transit)']],
    ['TG', 'Togo', '多哥', ['Lome']],
    ['BJ', 'Benin', '贝宁', ['Cotonou']],
    ['GM', 'Gambia', '冈比亚', ['Banjul']],
    ['GN', 'Guinea', '几内亚', ['Conakry', 'Kamsar']],
    ['SL', 'Sierra Leone', '塞拉利昂', ['Freetown']],
    ['LR', 'Liberia', '利比里亚', ['Monrovia', 'Buchanan']],
    ['MR', 'Mauritania', '毛里塔尼亚', ['Nouakchott', 'Nouadhibou']],
    ['CV', 'Cape Verde', '佛得角', ['Praia', 'Mindelo']],
    ['GQ', 'Equatorial Guinea', '赤道几内亚', ['Malabo', 'Bata']],
    ['ST', 'Sao Tome and Principe', '圣多美和普林西比', ['Sao Tome']],
    ['MU', 'Mauritius', '毛里求斯', ['Port Louis']],
    ['MG', 'Madagascar', '马达加斯加', ['Toamasina', 'Antsiranana']],
    ['SC', 'Seychelles', '塞舌尔', ['Port Victoria']],
    ['KM', 'Comoros', '科摩罗', ['Moroni', 'Mutsamudu']],
    ['ER', 'Eritrea', '厄立特里亚', ['Massawa', 'Assab']],
    ['IN', 'India', '印度', ['Nhava Sheva (JNPT)', 'Mundra', 'Chennai', 'Kolkata', 'Cochin', 'Kandla', 'Tuticorin', 'Visakhapatnam']],
    ['PK', 'Pakistan', '巴基斯坦', ['Karachi', 'Port Qasim', 'Gwadar']],
    ['BD', 'Bangladesh', '孟加拉国', ['Chittagong', 'Mongla', 'Dhaka ICD']],
    ['LK', 'Sri Lanka', '斯里兰卡', ['Colombo', 'Hambantota']],
    ['NP', 'Nepal', '尼泊尔', ['Kolkata (transit)', 'Haldia (transit)', 'Birgunj ICD']],
    ['BT', 'Bhutan', '不丹', ['Kolkata (transit)']],
    ['MV', 'Maldives', '马尔代夫', ['Male']],
    ['AF', 'Afghanistan', '阿富汗', ['Karachi (transit)', 'Bandar Abbas (transit)', 'Chabahar (transit)', 'Hairatan (rail)']],
    ['MM', 'Myanmar', '缅甸', ['Yangon', 'Thilawa']],
    ['TH', 'Thailand', '泰国', ['Laem Chabang', 'Bangkok', 'Songkhla']],
    ['VN', 'Vietnam', '越南', ['Ho Chi Minh (Cat Lai)', 'Hai Phong', 'Da Nang', 'Cai Mep']],
    ['KH', 'Cambodia', '柬埔寨', ['Sihanoukville', 'Phnom Penh']],
    ['LA', 'Laos', '老挝', ['Bangkok (transit)', 'Ho Chi Minh (transit)', 'Vientiane (rail)']],
    ['MY', 'Malaysia', '马来西亚', ['Port Klang', 'Tanjung Pelepas', 'Penang', 'Kuching', 'Kota Kinabalu']],
    ['SG', 'Singapore', '新加坡', ['Singapore']],
    ['ID', 'Indonesia', '印度尼西亚', ['Jakarta (Tanjung Priok)', 'Surabaya', 'Belawan', 'Semarang', 'Makassar']],
    ['PH', 'Philippines', '菲律宾', ['Manila', 'Subic Bay', 'Cebu', 'Davao']],
    ['BN', 'Brunei', '文莱', ['Muara']],
    ['TL', 'Timor-Leste', '东帝汶', ['Dili']],
    ['JP', 'Japan', '日本', ['Yokohama', 'Tokyo', 'Nagoya', 'Osaka', 'Kobe', 'Hakata']],
    ['KR', 'South Korea', '韩国', ['Busan', 'Incheon', 'Gwangyang', 'Ulsan']],
    ['KP', 'North Korea', '朝鲜', ['Pyongyang', 'Nampo']],
    ['MN', 'Mongolia', '蒙古', ['Tianjin (transit)', 'Erenhot (rail)', 'Ulaanbaatar (rail)']],
    ['RU', 'Russia', '俄罗斯', ['Novorossiysk', 'St. Petersburg', 'Vladivostok', 'Kaliningrad']],
    ['KZ', 'Kazakhstan', '哈萨克斯坦', ['Aktau', 'Almaty (rail)', 'Khorgos (rail)']],
    ['UZ', 'Uzbekistan', '乌兹别克斯坦', ['Khorgos (rail)', 'Aktau (transit)']],
    ['KG', 'Kyrgyzstan', '吉尔吉斯斯坦', ['Khorgos (transit)']],
    ['TJ', 'Tajikistan', '塔吉克斯坦', ['Khorgos (transit)']],
    ['TM', 'Turkmenistan', '土库曼斯坦', ['Aktau (transit)', 'Bandar Abbas (transit)']],
    ['AZ', 'Azerbaijan', '阿塞拜疆', ['Baku']],
    ['GE', 'Georgia', '格鲁吉亚', ['Poti', 'Batumi']],
    ['AM', 'Armenia', '亚美尼亚', ['Poti (transit)']],
    ['UA', 'Ukraine', '乌克兰', ['Odessa', 'Pivdennyi', 'Chornomorsk']],
    ['MD', 'Moldova', '摩尔多瓦', ['Constanta (transit)', 'Odessa (transit)']],
    ['BY', 'Belarus', '白俄罗斯', ['Klaipeda (transit)', 'St. Petersburg (transit)']],
    ['PL', 'Poland', '波兰', ['Gdansk', 'Gdynia', 'Szczecin']],
    ['LT', 'Lithuania', '立陶宛', ['Klaipeda']],
    ['LV', 'Latvia', '拉脱维亚', ['Riga', 'Ventspils']],
    ['EE', 'Estonia', '爱沙尼亚', ['Tallinn', 'Muuga']],
    ['FI', 'Finland', '芬兰', ['Helsinki', 'Kotka', 'Turku']],
    ['SE', 'Sweden', '瑞典', ['Gothenburg', 'Stockholm', 'Malmo']],
    ['NO', 'Norway', '挪威', ['Oslo', 'Bergen', 'Stavanger']],
    ['DK', 'Denmark', '丹麦', ['Copenhagen', 'Aarhus']],
    ['DE', 'Germany', '德国', ['Hamburg', 'Bremerhaven', 'Bremen', 'Wilhelmshaven']],
    ['NL', 'Netherlands', '荷兰', ['Rotterdam', 'Amsterdam']],
    ['BE', 'Belgium', '比利时', ['Antwerp', 'Zeebrugge', 'Ghent']],
    ['FR', 'France', '法国', ['Le Havre', 'Marseille', 'Fos-sur-Mer', 'Dunkirk']],
    ['GB', 'United Kingdom', '英国', ['Felixstowe', 'Southampton', 'London Gateway', 'Liverpool']],
    ['IE', 'Ireland', '爱尔兰', ['Dublin', 'Cork']],
    ['ES', 'Spain', '西班牙', ['Valencia', 'Barcelona', 'Algeciras', 'Bilbao', 'Las Palmas']],
    ['PT', 'Portugal', '葡萄牙', ['Lisbon', 'Leixoes', 'Sines']],
    ['IT', 'Italy', '意大利', ['Genoa', 'La Spezia', 'Naples', 'Gioia Tauro', 'Trieste']],
    ['GR', 'Greece', '希腊', ['Piraeus', 'Thessaloniki']],
    ['MT', 'Malta', '马耳他', ['Marsaxlokk', 'Valletta']],
    ['CY', 'Cyprus', '塞浦路斯', ['Limassol', 'Larnaca']],
    ['HR', 'Croatia', '克罗地亚', ['Rijeka', 'Split']],
    ['SI', 'Slovenia', '斯洛文尼亚', ['Koper']],
    ['RS', 'Serbia', '塞尔维亚', ['Koper (transit)', 'Constanta (transit)']],
    ['BA', 'Bosnia and Herzegovina', '波黑', ['Rijeka (transit)']],
    ['MK', 'North Macedonia', '北马其顿', ['Thessaloniki (transit)']],
    ['AL', 'Albania', '阿尔巴尼亚', ['Durres']],
    ['BG', 'Bulgaria', '保加利亚', ['Varna', 'Burgas']],
    ['RO', 'Romania', '罗马尼亚', ['Constanta']],
    ['HU', 'Hungary', '匈牙利', ['Koper (transit)', 'Hamburg (transit)']],
    ['CZ', 'Czechia', '捷克', ['Hamburg (transit)', 'Gdansk (transit)']],
    ['SK', 'Slovakia', '斯洛伐克', ['Koper (transit)', 'Hamburg (transit)']],
    ['AT', 'Austria', '奥地利', ['Hamburg (transit)', 'Koper (transit)']],
    ['CH', 'Switzerland', '瑞士', ['Genoa (transit)', 'Rotterdam (transit)']],
    ['LU', 'Luxembourg', '卢森堡', ['Antwerp (transit)']],
    ['US', 'United States', '美国', ['Los Angeles', 'Long Beach', 'New York', 'Savannah', 'Houston', 'Seattle', 'Oakland', 'Miami']],
    ['CA', 'Canada', '加拿大', ['Vancouver', 'Montreal', 'Toronto', 'Halifax']],
    ['MX', 'Mexico', '墨西哥', ['Manzanillo', 'Veracruz', 'Lazaro Cardenas', 'Altamira']],
    ['GT', 'Guatemala', '危地马拉', ['Puerto Quetzal', 'Santo Tomas']],
    ['HN', 'Honduras', '洪都拉斯', ['Puerto Cortes', 'La Ceiba']],
    ['SV', 'El Salvador', '萨尔瓦多', ['Acajutla']],
    ['NI', 'Nicaragua', '尼加拉瓜', ['Corinto']],
    ['CR', 'Costa Rica', '哥斯达黎加', ['Puerto Limon', 'Caldera']],
    ['PA', 'Panama', '巴拿马', ['Balboa', 'Colon', 'Manzanillo (Panama)']],
    ['CU', 'Cuba', '古巴', ['Havana', 'Mariel']],
    ['JM', 'Jamaica', '牙买加', ['Kingston']],
    ['HT', 'Haiti', '海地', ['Port-au-Prince']],
    ['DO', 'Dominican Republic', '多米尼加', ['Santo Domingo', 'Caucedo']],
    ['PR', 'Puerto Rico', '波多黎各', ['San Juan']],
    ['TT', 'Trinidad and Tobago', '特立尼达和多巴哥', ['Port of Spain', 'Point Lisas']],
    ['BB', 'Barbados', '巴巴多斯', ['Bridgetown']],
    ['BS', 'Bahamas', '巴哈马', ['Nassau', 'Freeport']],
    ['CO', 'Colombia', '哥伦比亚', ['Cartagena', 'Buenaventura', 'Barranquilla']],
    ['VE', 'Venezuela', '委内瑞拉', ['La Guaira', 'Puerto Cabello']],
    ['EC', 'Ecuador', '厄瓜多尔', ['Guayaquil', 'Manta']],
    ['PE', 'Peru', '秘鲁', ['Callao', 'Paita', 'Matarani']],
    ['BO', 'Bolivia', '玻利维亚', ['Arica (transit)', 'Iquique (transit)', 'Ilo (transit)', 'Matarani (transit)']],
    ['BR', 'Brazil', '巴西', ['Santos', 'Paranagua', 'Rio Grande', 'Itapoa', 'Suape']],
    ['PY', 'Paraguay', '巴拉圭', ['Asuncion (river)', 'Buenos Aires (transit)', 'Villeta (river)', 'Montevideo (transit)']],
    ['UY', 'Uruguay', '乌拉圭', ['Montevideo', 'Nueva Palmira']],
    ['AR', 'Argentina', '阿根廷', ['Buenos Aires', 'Rosario', 'Bahia Blanca']],
    ['CL', 'Chile', '智利', ['San Antonio', 'Valparaiso', 'Iquique']],
    ['AU', 'Australia', '澳大利亚', ['Sydney', 'Melbourne', 'Brisbane', 'Fremantle', 'Adelaide']],
    ['NZ', 'New Zealand', '新西兰', ['Auckland', 'Tauranga', 'Lyttelton']],
    ['PG', 'Papua New Guinea', '巴布亚新几内亚', ['Port Moresby', 'Lae']],
    ['FJ', 'Fiji', '斐济', ['Suva', 'Lautoka']],
    ['SB', 'Solomon Islands', '所罗门群岛', ['Honiara']],
    ['VU', 'Vanuatu', '瓦努阿图', ['Port Vila']],
    ['WS', 'Samoa', '萨摩亚', ['Apia']],
    ['TO', 'Tonga', '汤加', ['Nuku\'alofa']],
    ['NC', 'New Caledonia', '新喀里多尼亚', ['Noumea']],
    ['PF', 'French Polynesia', '法属波利尼西亚', ['Papeete']],
  ];

  const CURRENCIES = [
    ['USD', '美元'], ['CNY', '人民币'], ['EUR', '欧元'], ['GBP', '英镑'],
    ['AED', '迪拉姆'], ['SAR', '里亚尔'], ['QAR', '卡塔尔里亚尔'], ['KWD', '科威特第纳尔'],
    ['OMR', '阿曼里亚尔'], ['BHD', '巴林第纳尔'], ['JOD', '约旦第纳尔'], ['ILS', '新谢克尔'],
    ['TRY', '土耳其里拉'], ['EGP', '埃及镑'], ['DZD', '阿尔及利亚第纳尔'], ['MAD', '摩洛哥迪拉姆'],
    ['TND', '突尼斯第纳尔'], ['LYD', '利比亚第纳尔'], ['SDG', '苏丹镑'], ['ETB', '比尔'],
    ['KES', '肯尼亚先令'], ['TZS', '坦桑尼亚先令'], ['UGX', '乌干达先令'], ['NGN', '奈拉'],
    ['GHS', '塞地'], ['XOF', '西非法郎'], ['XAF', '中非法郎'], ['ZAR', '兰特'],
    ['MZN', '梅蒂卡尔'], ['AOA', '宽扎'], ['ZMW', '赞比亚克瓦查'], ['MWK', '马拉维克瓦查'],
    ['MUR', '毛里求斯卢比'], ['MGA', '阿里亚里'], ['DJF', '吉布提法郎'], ['SOS', '索马里先令'],
    ['INR', '印度卢比'], ['PKR', '巴基斯坦卢比'], ['BDT', '塔卡'], ['LKR', '斯里兰卡卢比'],
    ['NPR', '尼泊尔卢比'], ['MMK', '缅元'], ['THB', '泰铢'], ['VND', '越南盾'],
    ['KHR', '瑞尔'], ['LAK', '基普'], ['MYR', '林吉特'], ['SGD', '新加坡元'],
    ['IDR', '印尼盾'], ['PHP', '菲律宾比索'], ['BND', '文莱元'], ['JPY', '日元'],
    ['KRW', '韩元'], ['RUB', '卢布'], ['KZT', '坚戈'], ['UZS', '苏姆'],
    ['AZN', '马纳特'], ['GEL', '拉里'], ['UAH', '格里夫纳'], ['PLN', '兹罗提'],
    ['CZK', '捷克克朗'], ['HUF', '福林'], ['RON', '列伊'], ['BGN', '列弗'],
    ['RSD', '塞尔维亚第纳尔'], ['CHF', '瑞士法郎'], ['SEK', '瑞典克朗'], ['NOK', '挪威克朗'],
    ['DKK', '丹麦克朗'], ['ISK', '冰岛克朗'], ['BRL', '雷亚尔'], ['ARS', '阿根廷比索'],
    ['CLP', '智利比索'], ['COP', '哥伦比亚比索'], ['PEN', '索尔'], ['BOB', '玻利维亚诺'],
    ['PYG', '瓜拉尼'], ['UYU', '乌拉圭比索'], ['MXN', '墨西哥比索'], ['CAD', '加元'],
    ['AUD', '澳元'], ['NZD', '新西兰元'],
  ];

  const UNITS = [
    ['UNIT', '台/辆'], ['PCS', '件'], ['SET', '套'], ['LOT', '批'], ['PAIR', '双'],
    ['CARTON', '箱'], ['PALLET', '托'], ['CASE', '箱'], ['BAG', '袋'], ['DRUM', '桶'],
    ['TON', '吨'], ['KGS', '千克'], ['CBM', '立方米'], ['SQM', '平方米'], ['M', '米'],
    ['ROLL', '卷'], ['SHEET', '张'], ['PIECE', '片'],
  ];

  const VALIDITY_PRESETS = [7, 15, 30, 45, 60, 90];

  const countries = RAW.map(([code, en, zh, ports]) => ({ code, en, zh, ports: ports || [] }));

  function findCountry(keyword) {
    const raw = String(keyword || '').trim();
    if (!raw) return null;
    // 下拉回填的是「尼日利亚（NG）」/「Nigeria (NG)」，先剥掉括号里的代码再比
    const bare = raw.replace(/[（(][^）)]*[）)]/g, '').trim();
    const q = bare.toLowerCase();
    return (
      countries.find((item) => item.code.toLowerCase() === q) ||
      countries.find((item) => item.code.toLowerCase() === raw.toLowerCase()) ||
      countries.find((item) => item.zh === bare) ||
      countries.find((item) => item.en.toLowerCase() === q) ||
      countries.find((item) => (item.zh && (item.zh.includes(bare) || bare.includes(item.zh)))) ||
      countries.find((item) => item.en.toLowerCase().includes(q) || q.includes(item.en.toLowerCase())) ||
      null
    );
  }

  function portsOf(keyword) {
    const hit = findCountry(keyword);
    return hit ? hit.ports.slice() : [];
  }

  // 国家字段的展示值：中文名 + 代码，回填时也能被 findCountry 认出来
  function countryLabel(item, lang) {
    if (!item) return '';
    return lang === 'zh' ? `${item.zh}（${item.code}）` : `${item.en} (${item.code})`;
  }

  window.YanJieGeo = {
    countries,
    currencies: CURRENCIES,
    units: UNITS,
    validityPresets: VALIDITY_PRESETS,
    findCountry,
    portsOf,
    countryLabel,
  };
})();
