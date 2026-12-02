/* 猫头鹰 · 客户当地时间
 * 号码国家码 → IANA 时区。时区换算走系统内置的 Intl/IANA 库（与言界「世界时间」同源），
 * 不依赖联网接口，断网也能显示。
 */
(function () {
  // [国旗, 中文名, IANA 时区]；多时区国家取首都/主要港口所在时区
  const CC = {
    1: ['🇺🇸', '美国/加拿大', 'America/New_York'],
    7: ['🇷🇺', '俄罗斯', 'Europe/Moscow'],
    20: ['🇪🇬', '埃及', 'Africa/Cairo'],
    27: ['🇿🇦', '南非', 'Africa/Johannesburg'],
    30: ['🇬🇷', '希腊', 'Europe/Athens'],
    31: ['🇳🇱', '荷兰', 'Europe/Amsterdam'],
    32: ['🇧🇪', '比利时', 'Europe/Brussels'],
    33: ['🇫🇷', '法国', 'Europe/Paris'],
    34: ['🇪🇸', '西班牙', 'Europe/Madrid'],
    36: ['🇭🇺', '匈牙利', 'Europe/Budapest'],
    39: ['🇮🇹', '意大利', 'Europe/Rome'],
    40: ['🇷🇴', '罗马尼亚', 'Europe/Bucharest'],
    41: ['🇨🇭', '瑞士', 'Europe/Zurich'],
    43: ['🇦🇹', '奥地利', 'Europe/Vienna'],
    44: ['🇬🇧', '英国', 'Europe/London'],
    45: ['🇩🇰', '丹麦', 'Europe/Copenhagen'],
    46: ['🇸🇪', '瑞典', 'Europe/Stockholm'],
    47: ['🇳🇴', '挪威', 'Europe/Oslo'],
    48: ['🇵🇱', '波兰', 'Europe/Warsaw'],
    49: ['🇩🇪', '德国', 'Europe/Berlin'],
    51: ['🇵🇪', '秘鲁', 'America/Lima'],
    52: ['🇲🇽', '墨西哥', 'America/Mexico_City'],
    53: ['🇨🇺', '古巴', 'America/Havana'],
    54: ['🇦🇷', '阿根廷', 'America/Argentina/Buenos_Aires'],
    55: ['🇧🇷', '巴西', 'America/Sao_Paulo'],
    56: ['🇨🇱', '智利', 'America/Santiago'],
    57: ['🇨🇴', '哥伦比亚', 'America/Bogota'],
    58: ['🇻🇪', '委内瑞拉', 'America/Caracas'],
    60: ['🇲🇾', '马来西亚', 'Asia/Kuala_Lumpur'],
    61: ['🇦🇺', '澳大利亚', 'Australia/Sydney'],
    62: ['🇮🇩', '印度尼西亚', 'Asia/Jakarta'],
    63: ['🇵🇭', '菲律宾', 'Asia/Manila'],
    64: ['🇳🇿', '新西兰', 'Pacific/Auckland'],
    65: ['🇸🇬', '新加坡', 'Asia/Singapore'],
    66: ['🇹🇭', '泰国', 'Asia/Bangkok'],
    81: ['🇯🇵', '日本', 'Asia/Tokyo'],
    82: ['🇰🇷', '韩国', 'Asia/Seoul'],
    84: ['🇻🇳', '越南', 'Asia/Ho_Chi_Minh'],
    86: ['🇨🇳', '中国', 'Asia/Shanghai'],
    90: ['🇹🇷', '土耳其', 'Europe/Istanbul'],
    91: ['🇮🇳', '印度', 'Asia/Kolkata'],
    92: ['🇵🇰', '巴基斯坦', 'Asia/Karachi'],
    93: ['🇦🇫', '阿富汗', 'Asia/Kabul'],
    94: ['🇱🇰', '斯里兰卡', 'Asia/Colombo'],
    95: ['🇲🇲', '缅甸', 'Asia/Yangon'],
    98: ['🇮🇷', '伊朗', 'Asia/Tehran'],
    212: ['🇲🇦', '摩洛哥', 'Africa/Casablanca'],
    213: ['🇩🇿', '阿尔及利亚', 'Africa/Algiers'],
    216: ['🇹🇳', '突尼斯', 'Africa/Tunis'],
    218: ['🇱🇾', '利比亚', 'Africa/Tripoli'],
    220: ['🇬🇲', '冈比亚', 'Africa/Banjul'],
    221: ['🇸🇳', '塞内加尔', 'Africa/Dakar'],
    222: ['🇲🇷', '毛里塔尼亚', 'Africa/Nouakchott'],
    223: ['🇲🇱', '马里', 'Africa/Bamako'],
    224: ['🇬🇳', '几内亚', 'Africa/Conakry'],
    225: ['🇨🇮', '科特迪瓦', 'Africa/Abidjan'],
    226: ['🇧🇫', '布基纳法索', 'Africa/Ouagadougou'],
    227: ['🇳🇪', '尼日尔', 'Africa/Niamey'],
    228: ['🇹🇬', '多哥', 'Africa/Lome'],
    229: ['🇧🇯', '贝宁', 'Africa/Porto-Novo'],
    230: ['🇲🇺', '毛里求斯', 'Indian/Mauritius'],
    231: ['🇱🇷', '利比里亚', 'Africa/Monrovia'],
    232: ['🇸🇱', '塞拉利昂', 'Africa/Freetown'],
    233: ['🇬🇭', '加纳', 'Africa/Accra'],
    234: ['🇳🇬', '尼日利亚', 'Africa/Lagos'],
    235: ['🇹🇩', '乍得', 'Africa/Ndjamena'],
    236: ['🇨🇫', '中非', 'Africa/Bangui'],
    237: ['🇨🇲', '喀麦隆', 'Africa/Douala'],
    240: ['🇬🇶', '赤道几内亚', 'Africa/Malabo'],
    241: ['🇬🇦', '加蓬', 'Africa/Libreville'],
    242: ['🇨🇬', '刚果（布）', 'Africa/Brazzaville'],
    243: ['🇨🇩', '刚果（金）', 'Africa/Kinshasa'],
    244: ['🇦🇴', '安哥拉', 'Africa/Luanda'],
    245: ['🇬🇼', '几内亚比绍', 'Africa/Bissau'],
    249: ['🇸🇩', '苏丹', 'Africa/Khartoum'],
    250: ['🇷🇼', '卢旺达', 'Africa/Kigali'],
    251: ['🇪🇹', '埃塞俄比亚', 'Africa/Addis_Ababa'],
    252: ['🇸🇴', '索马里', 'Africa/Mogadishu'],
    253: ['🇩🇯', '吉布提', 'Africa/Djibouti'],
    254: ['🇰🇪', '肯尼亚', 'Africa/Nairobi'],
    255: ['🇹🇿', '坦桑尼亚', 'Africa/Dar_es_Salaam'],
    256: ['🇺🇬', '乌干达', 'Africa/Kampala'],
    257: ['🇧🇮', '布隆迪', 'Africa/Bujumbura'],
    258: ['🇲🇿', '莫桑比克', 'Africa/Maputo'],
    260: ['🇿🇲', '赞比亚', 'Africa/Lusaka'],
    261: ['🇲🇬', '马达加斯加', 'Indian/Antananarivo'],
    263: ['🇿🇼', '津巴布韦', 'Africa/Harare'],
    264: ['🇳🇦', '纳米比亚', 'Africa/Windhoek'],
    265: ['🇲🇼', '马拉维', 'Africa/Blantyre'],
    267: ['🇧🇼', '博茨瓦纳', 'Africa/Gaborone'],
    268: ['🇸🇿', '斯威士兰', 'Africa/Mbabane'],
    269: ['🇰🇲', '科摩罗', 'Indian/Comoro'],
    355: ['🇦🇱', '阿尔巴尼亚', 'Europe/Tirane'],
    356: ['🇲🇹', '马耳他', 'Europe/Malta'],
    357: ['🇨🇾', '塞浦路斯', 'Asia/Nicosia'],
    358: ['🇫🇮', '芬兰', 'Europe/Helsinki'],
    370: ['🇱🇹', '立陶宛', 'Europe/Vilnius'],
    371: ['🇱🇻', '拉脱维亚', 'Europe/Riga'],
    372: ['🇪🇪', '爱沙尼亚', 'Europe/Tallinn'],
    380: ['🇺🇦', '乌克兰', 'Europe/Kyiv'],
    381: ['🇷🇸', '塞尔维亚', 'Europe/Belgrade'],
    385: ['🇭🇷', '克罗地亚', 'Europe/Zagreb'],
    420: ['🇨🇿', '捷克', 'Europe/Prague'],
    421: ['🇸🇰', '斯洛伐克', 'Europe/Bratislava'],
    501: ['🇧🇿', '伯利兹', 'America/Belize'],
    502: ['🇬🇹', '危地马拉', 'America/Guatemala'],
    503: ['🇸🇻', '萨尔瓦多', 'America/El_Salvador'],
    504: ['🇭🇳', '洪都拉斯', 'America/Tegucigalpa'],
    505: ['🇳🇮', '尼加拉瓜', 'America/Managua'],
    506: ['🇨🇷', '哥斯达黎加', 'America/Costa_Rica'],
    507: ['🇵🇦', '巴拿马', 'America/Panama'],
    509: ['🇭🇹', '海地', 'America/Port-au-Prince'],
    591: ['🇧🇴', '玻利维亚', 'America/La_Paz'],
    593: ['🇪🇨', '厄瓜多尔', 'America/Guayaquil'],
    595: ['🇵🇾', '巴拉圭', 'America/Asuncion'],
    598: ['🇺🇾', '乌拉圭', 'America/Montevideo'],
    855: ['🇰🇭', '柬埔寨', 'Asia/Phnom_Penh'],
    856: ['🇱🇦', '老挝', 'Asia/Vientiane'],
    880: ['🇧🇩', '孟加拉', 'Asia/Dhaka'],
    961: ['🇱🇧', '黎巴嫩', 'Asia/Beirut'],
    962: ['🇯🇴', '约旦', 'Asia/Amman'],
    963: ['🇸🇾', '叙利亚', 'Asia/Damascus'],
    964: ['🇮🇶', '伊拉克', 'Asia/Baghdad'],
    965: ['🇰🇼', '科威特', 'Asia/Kuwait'],
    966: ['🇸🇦', '沙特', 'Asia/Riyadh'],
    967: ['🇾🇪', '也门', 'Asia/Aden'],
    968: ['🇴🇲', '阿曼', 'Asia/Muscat'],
    971: ['🇦🇪', '阿联酋', 'Asia/Dubai'],
    972: ['🇮🇱', '以色列', 'Asia/Jerusalem'],
    973: ['🇧🇭', '巴林', 'Asia/Bahrain'],
    974: ['🇶🇦', '卡塔尔', 'Asia/Qatar'],
    976: ['🇲🇳', '蒙古', 'Asia/Ulaanbaatar'],
  };

  // 长码优先，避免 +1 抢走 +234
  const LENGTHS = [3, 2, 1];

  function lookup(number) {
    const digits = String(number || '').replace(/\D/g, '');
    if (!digits) return null;
    for (const len of LENGTHS) {
      const key = digits.slice(0, len);
      if (CC[key]) return { ...CC[key], code: '+' + key };
    }
    return null;
  }

  function timeIn(zone) {
    try {
      return new Intl.DateTimeFormat('zh-CN', {
        timeZone: zone,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date());
    } catch {
      return '';
    }
  }

  function offsetIn(zone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        timeZoneName: 'shortOffset',
      }).formatToParts(new Date());
      const raw = (parts.find((p) => p.type === 'timeZoneName') || {}).value || '';
      return raw.replace('GMT', 'UTC') || '';
    } catch {
      return '';
    }
  }

  function dayDiff(zone) {
    try {
      const fmt = (tz) =>
        new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      const theirs = fmt(zone);
      const mine = fmt(Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai');
      if (theirs === mine) return 0;
      return theirs > mine ? 1 : -1;
    } catch {
      return 0;
    }
  }

  globalThis.__OWL_CLOCK__ = { lookup, timeIn, offsetIn, dayDiff, CC };
})();
