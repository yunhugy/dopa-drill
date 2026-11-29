// Data-quality tests for the Chinese question bank (phase-1 audit, round 2).
//
// These tests are written against the DATA (chinese_pinyin_data.js), not against
// a pinned total: the audit removed ambiguous / unsupported readings, so the bank
// is allowed to shrink. The size is derived from its parts instead
// (handwritten + one item per pinyin reading + one item per idiom row).
//
// Why hand-written cases are unavoidable: a wrong or ambiguous pinyin answer is
// still structurally valid (4 unique options, answer listed, explanation), so
// structure tests cannot catch it. Lexicographic evidence is required per case,
// and each case below names the evidence in a comment. This is NOT a claim that
// every row has been verified against an authoritative dictionary — it is the
// set of rows this audit actually checked.
//
// Evidence (public dictionaries, read during the audit):
//   汉典 https://www.zdic.net/hans/<字>
//     冠 guān=帽子 / guàn=冠军·加冠   https://www.zdic.net/hans/%E5%86%A0
//     雀 què=雀跃（qiāo 仅〔雀子〕=雀斑）https://www.zdic.net/hans/%E9%9B%80
//     钥 yào=钥匙 / yuè=锁钥        https://www.zdic.net/hans/%E9%92%A5
//     兴 xìng=高兴·兴趣 / xīng=兴奋 https://www.zdic.net/hans/%E5%85%B4
//     累 léi=累累 / lěi=积累 / lèi=劳累 https://www.zdic.net/hans/%E7%B4%AF
//     刨 bào=刨子 / páo=刨除        https://www.zdic.net/hans/%E5%88%A8
//     龟 qiū=龟兹 / jūn=龟裂        https://www.zdic.net/hans/%E9%BE%9F
//     糊 hú=糊口 / hù=糊弄          https://www.zdic.net/hans/%E7%B3%8A
//     朴 pǔ=朴素 / pō=朴刀          https://www.zdic.net/hans/%E6%9C%B4
//     蹊 xī=蹊径 / qī=蹊跷          https://www.zdic.net/hans/%E8%B9%8A
//     塞 sāi=塞车 / sài=塞外 / sè=闭塞 https://www.zdic.net/hans/%E5%A1%9E
//     煞 shā=煞尾 / shà=煞白        https://www.zdic.net/hans/%E7%85%9E
//     剥 bō=剥削 / bāo=剥花生       https://www.zdic.net/hans/%E5%89%A5
//     卷 juǎn=花卷 / juàn=试卷       https://www.zdic.net/hans/%E5%8D%B7
//     倔 jué=倔强 / juè=倔脾气       https://www.zdic.net/hans/%E5%80%94
//     扒 bā=扒车 / pá=扒草          https://www.zdic.net/hans/%E6%89%92
//     朝 zhāo=朝露（朝阳 zhāo/cháo 双读）/ cháo=朝代 https://www.zdic.net/hans/%E6%9C%9D
//     澄 chéng=澄澈 / dèng=澄沙（澄清 chéng/dèng 双读）https://www.zdic.net/hans/%E6%BE%84
//     落 luò=落地 / là=丢三落四 / lào=落枕（落下 là/luò 双读）https://www.zdic.net/hans/%E8%90%BD
//     掘/渠/荏/傀/栖/缴/熟：只有单音或仅有生僻例词，见各条目注释
//   教育部《重編國語辭典修訂本》勒緊＝ㄌㄟ ㄐㄧㄣˇ（lēi jǐn）
//     https://dict.revised.moe.edu.tw/search.jsp?md=1&word=%E5%8B%92%E7%B7%8A
//     （审核报告给的 dictView.jsp?ID=15565 实际指向「胞間連絲」，不是「勒」，ID 已失效）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RAW_QUESTION_BANK,
  CHINESE_QUESTION_COUNT,
} from '../app/js/chinese_bank.js';
import {
  GENERATED_QUESTION_BANK,
  GENERATED_PINYIN_BANK,
  stripTones,
} from '../app/js/chinese_gen.js';
import { PINYIN_TABLE } from '../app/js/chinese_pinyin_data.js';
import { IDIOM_TABLE } from '../app/js/chinese_idiom_data.js';

const entryOf = (char) => {
  const hits = PINYIN_TABLE.filter((e) => e.char === char);
  assert.equal(hits.length, 1, `exactly one PINYIN_TABLE entry for ${char}`);
  return hits[0];
};
const readingsOf = (char) => entryOf(char).readings.map(([p, w]) => [p, w]);
const readingFor = (char, word) => {
  const hit = entryOf(char).readings.find(([, w]) => w === word);
  assert.ok(hit, `“${word}” is an example word of ${char}`);
  return hit[0];
};
const allExamples = () => PINYIN_TABLE.flatMap((e) => e.readings.map(([p, w]) => [e.char, p, w]));

// ---------------------------------------------------------------- A. corrected answers
test('corrected readings (audit list, round 1 + round 2)', () => {
  const expected = {
    冠: [['guān', '皇冠'], ['guàn', '冠军']],
    雀: [['què', '雀跃']],
    钥: [['yào', '钥匙'], ['yuè', '锁钥']],
    兴: [['xīng', '兴奋'], ['xìng', '高兴']],
    累: [['lěi', '积累'], ['lèi', '劳累'], ['léi', '果实累累']],
    刨: [['bào', '刨子'], ['páo', '刨除']],
    龟: [['guī', '乌龟'], ['qiū', '龟兹'], ['jūn', '龟裂']],
    糊: [['hú', '糊口'], ['hù', '糊弄']],
    朴: [['pǔ', '朴素'], ['pō', '朴刀']],
    蹊: [['xī', '蹊径'], ['qī', '蹊跷']],
    塞: [['sāi', '塞车'], ['sài', '塞外'], ['sè', '闭塞']],
    煞: [['shā', '煞尾'], ['shà', '煞白']],
    剥: [['bō', '剥削'], ['bāo', '剥花生']],
    卷: [['juǎn', '花卷'], ['juàn', '试卷']],
    倔: [['jué', '倔强'], ['juè', '倔脾气']],
    扒: [['bā', '扒车'], ['pá', '扒草']],
    朝: [['cháo', '朝代'], ['zhāo', '朝露']],
    澄: [['chéng', '澄澈'], ['dèng', '澄沙']],
    落: [['luò', '落地'], ['là', '丢三落四'], ['lào', '落枕']],
  };
  for (const [char, want] of Object.entries(expected)) {
    assert.deepEqual(readingsOf(char), want, `readings of ${char}`);
  }
});

test('the reported wrong answers are gone', () => {
  const wrong = [
    ['冠', 'guān', '冠军'], ['雀', 'qiāo', '雀跃'], ['钥', 'yuè', '钥匙'],
    ['兴', 'xīng', '高兴'], ['累', 'lei', '果子累累'], ['累', 'lěi', '果实累累'],
    ['刨', 'páo', '刨子'], ['刨', 'bào', '刨除'], ['龟', 'jūn', '龟兹'],
    ['龟', 'qiū', '龟裂'], ['糊', 'hù', '糊口'], ['朴', 'piáo', '朴刀'],
    ['蹊', 'qī', '蹊径'], ['塞', 'sè', '塞外'], ['煞', 'shà', '煞尾'],
  ];
  for (const [char, pinyin, word] of wrong) {
    const hit = entryOf(char).readings.find(([p, w]) => p === pinyin && w === word);
    assert.equal(hit, undefined, `“${word}”的“${char}”must not be ${pinyin}`);
  }
});

test('冠 splits hat (guān) from first place / capping ceremony (guàn)', () => {
  assert.equal(readingFor('冠', '皇冠'), 'guān');
  assert.equal(readingFor('冠', '冠军'), 'guàn');
  const guan = entryOf('冠').readings.find(([p]) => p === 'guān');
  const guan4 = entryOf('冠').readings.find(([p]) => p === 'guàn');
  assert.ok(guan[2].includes('帽子'), 'guān gloss explains "帽子"');
  assert.ok(!guan[2].includes('第一'), 'guān gloss must not claim "第一"');
  assert.ok(guan4[2].includes('加冠'), 'guàn gloss mentions 加冠');
  assert.ok(guan4[2].includes('第一'), 'guàn gloss mentions 第一');
});

test('高兴 is xìng and 兴趣 is not turned into xīng', () => {
  assert.equal(readingFor('兴', '高兴'), 'xìng');
  for (const [char, p, w] of allExamples()) {
    assert.ok(!(char === '兴' && p === 'xīng' && (w === '高兴' || w === '兴趣')),
      `兴 must not be xīng in ${w}`);
  }
  const xing4 = entryOf('兴').readings.find(([p]) => p === 'xìng');
  assert.ok(xing4[2].includes('兴趣'), 'xìng gloss still documents 兴趣');
});

// ---------------------------------------------------------------- B/C. ambiguity
test('no example word is the bare character itself', () => {
  for (const [char, p, w] of allExamples()) {
    assert.ok(typeof w === 'string' && w.length >= 2, `${char}(${p}) needs a real word, got “${w}”`);
    assert.ok(!([...w].length === 1 && w === char), `${char} example must not be the bare char`);
  }
  for (const e of PINYIN_TABLE) {
    for (const [p, w, gloss] of e.readings) {
      assert.ok(typeof gloss === 'string' && gloss.length > 0, `${e.char}(${p}) gloss`);
      assert.ok(!/[A-Za-z]/.test(gloss), `${e.char}(${p}) gloss should be Chinese only: ${gloss}`);
    }
  }
});

// A word that reads two ways cannot carry a single-answer item: whichever
// reading is the answer, the other one is also legal for that word, so the
// distractor set would mark a correct reading wrong. Such words are not used.
// (Which reading is "correct" for each kept word comes from the dictionaries
// cited at the top of this file, not from this list.)
test('words with two legal readings produce no item at all', () => {
  const dual = ['扒饭', '扒开', '剥皮', '勒紧', '卷子', '朝阳', '澄清', '落下', '果子累累', '钥', '熟', '缴', '傀', '掘', '蹊', '栖', '渠', '荏', '勒'];
  for (const w of dual) {
    assert.ok(!allExamples().some(([, , x]) => x === w), `“${w}” must not be an example word`);
    assert.ok(!GENERATED_PINYIN_BANK.some((q) => q.prefix.startsWith(`“${w}”的`)), `no item for “${w}”`);
  }
});

// The positive half: each kept word is read exactly one way, and its item's
// answer is that reading. 勒紧 is deliberately absent — 汉典 and 教育部
// 《重編國語辭典》 give lēi jǐn, but it is also widely read lè, so it cannot
// carry a single-answer item; 勒 keeps only 勒令 (lè).
test('kept example words are read only one way', () => {
  const checked = [
    ['扒', '扒车', 'bā'], ['扒', '扒草', 'pá'],
    ['累', '果实累累', 'léi'],
    ['卷', '花卷', 'juǎn'], ['卷', '试卷', 'juàn'],
    ['剥', '剥削', 'bō'], ['剥', '剥花生', 'bāo'],
    ['刨', '刨子', 'bào'], ['刨', '刨除', 'páo'],
    ['朝', '朝露', 'zhāo'], ['朝', '朝代', 'cháo'],
    ['澄', '澄澈', 'chéng'], ['澄', '澄沙', 'dèng'],
    ['落', '落地', 'luò'], ['落', '丢三落四', 'là'], ['落', '落枕', 'lào'],
    ['龟', '龟兹', 'qiū'], ['龟', '龟裂', 'jūn'],
    ['钥', '钥匙', 'yào'], ['钥', '锁钥', 'yuè'],
    ['朴', '朴刀', 'pō'], ['朴', '朴素', 'pǔ'],
    ['塞', '塞外', 'sài'], ['塞', '闭塞', 'sè'], ['塞', '塞车', 'sāi'],
    ['倔', '倔脾气', 'juè'], ['蹊', '蹊跷', 'qī'], ['糊', '糊弄', 'hù'],
  ];
  for (const [char, word, want] of checked) {
    assert.equal(readingFor(char, word), want, `“${word}”的“${char}”`);
    const item = GENERATED_PINYIN_BANK.find((q) => q.prefix === `“${word}”的“${char}”读作：`);
    assert.ok(item, `item for “${word}”的“${char}”`);
    assert.equal(item.missing, want);
    assert.ok(item.explanation.includes(want), 'explanation states the reading');
  }
});

test('readings withdrawn for lack of a usable example word', () => {
  // Real dictionary readings, but only literary/obscure words exist
  // (傀俄 / 栖栖 / 矰缴 / 渠答 / 荏菽 / 掘 juè), and 朴's 姓 piáo is a
  // constructed example — withdrawn rather than kept with a bare character.
  assert.deepEqual(readingsOf('掘'), [['jué', '挖掘']]);
  assert.deepEqual(readingsOf('渠'), [['qú', '渠道']]);
  assert.deepEqual(readingsOf('荏'), [['rěn', '荏苒']]);
  assert.deepEqual(readingsOf('傀'), [['kuǐ', '傀儡']]);
  assert.deepEqual(readingsOf('栖'), [['qī', '栖息']]);
  assert.deepEqual(readingsOf('缴'), [['jiǎo', '缴纳']]);
  assert.deepEqual(readingsOf('熟'), [['shú', '成熟']]);
  assert.deepEqual(readingsOf('勒'), [['lè', '勒令']]);
  // 朴 keeps only the two readings with real, unambiguous words.
  assert.deepEqual(readingsOf('朴').map(([p]) => p), ['pǔ', 'pō']);
});

test('single-reading characters never become fake polyphone items', () => {
  const single = PINYIN_TABLE.filter((e) => e.readings.length === 1);
  assert.ok(single.length > 0, 'table has single-reading entries');
  for (const e of single) {
    const items = GENERATED_PINYIN_BANK.filter(
      (q) => q.prefix === `“${e.readings[0][1]}”的“${e.char}”读作：`);
    assert.equal(items.length, 1, `${e.char} produces exactly one item`);
    const [q] = items;
    assert.equal(q.missing, e.readings[0][0], `${e.char} answer`);
    for (const o of q.options) {
      if (o === q.missing) continue;
      assert.equal(stripTones(o), stripTones(q.missing),
        `${e.char} distractor ${o} must be a tone variant of ${q.missing}`);
    }
  }
});

// ---------------------------------------------------------------- generated bank
test('every pinyin item asks about an example word from the table', () => {
  const words = new Map();
  for (const [char, p, w] of allExamples()) words.set(`${char}|${w}`, p);
  assert.equal(GENERATED_PINYIN_BANK.length, words.size, 'one item per reading');
  for (const q of GENERATED_PINYIN_BANK) {
    const m = q.prefix.match(/^“(.+)”的“(.)”读作：$/);
    assert.ok(m, `prefix shape: ${q.prefix}`);
    const [, word, char] = m;
    const want = words.get(`${char}|${word}`);
    assert.ok(want, `“${word}” is a table example of ${char}`);
    assert.equal(q.missing, want, `answer for “${word}”的“${char}”`);
    assert.equal(q.options[0], q.missing, 'answer is listed first');
  }
});

test('multi-reading entries have distinct example words and matching answers', () => {
  for (const e of PINYIN_TABLE) {
    if (e.readings.length < 2) continue;
    const words = e.readings.map(([, w]) => w);
    assert.equal(new Set(words).size, words.length, `${e.char} example words are distinct`);
    for (const [p, w] of e.readings) {
      const q = GENERATED_PINYIN_BANK.find((x) => x.prefix === `“${w}”的“${e.char}”读作：`);
      assert.ok(q, `item for “${w}”的“${e.char}”`);
      assert.equal(q.missing, p);
      assert.ok(q.explanation.includes(p), 'explanation states the answer reading');
    }
  }
});

test('all bank items keep the deck contract (4 unique options, answer included)', () => {
  for (const q of RAW_QUESTION_BANK) {
    assert.ok(Number.isInteger(q.grade) && q.grade >= 1 && q.grade <= 6, `grade: ${q.prefix}`);
    assert.ok(['idiom', 'pinyin', 'typo', 'poem'].includes(q.type), `type: ${q.type}`);
    assert.equal(typeof q.prefix, 'string');
    assert.equal(typeof q.suffix, 'string');
    assert.ok(q.missing && q.missing.length > 0, `answer missing: ${q.prefix}`);
    assert.ok(Array.isArray(q.options) && q.options.length === 4, `4 options: ${q.prefix}${q.missing}`);
    assert.equal(new Set(q.options).size, 4, `unique options: ${q.prefix}${q.missing}`);
    assert.ok(q.options.includes(q.missing), `answer in options: ${q.prefix}${q.missing}`);
    assert.ok(q.explanation && q.explanation.length > 0, `explanation: ${q.prefix}`);
  }
});

test('bank size is derived from its parts, not pinned', () => {
  const readings = PINYIN_TABLE.reduce((n, e) => n + e.readings.length, 0);
  const handwritten = RAW_QUESTION_BANK.length - GENERATED_QUESTION_BANK.length;
  const idiom = IDIOM_TABLE.length;
  assert.equal(GENERATED_PINYIN_BANK.length, readings, 'one pinyin item per reading');
  assert.equal(GENERATED_QUESTION_BANK.length, readings + idiom, 'generated = pinyin + idiom');
  assert.equal(CHINESE_QUESTION_COUNT, handwritten + readings + idiom, 'total = handwritten + readings + idioms');
  assert.equal(CHINESE_QUESTION_COUNT, RAW_QUESTION_BANK.length);
  // The handwritten block is the stable part (240 rows); only the generated
  // part may shrink as ambiguous data is removed.
  assert.equal(handwritten, 240, `handwritten rows changed: ${handwritten}`);
  assert.equal(idiom, 239, `idiom rows changed: ${idiom}`);
});

test('all 24 grade × type skills still have questions', () => {
  const cells = new Map();
  for (const q of RAW_QUESTION_BANK) {
    const k = `${q.grade}|${q.type}`;
    cells.set(k, (cells.get(k) || 0) + 1);
  }
  for (let g = 1; g <= 6; g++) {
    for (const t of ['idiom', 'pinyin', 'typo', 'poem']) {
      assert.ok((cells.get(`${g}|${t}`) || 0) > 0, `grade ${g} ${t} has questions`);
    }
  }
});

// ---------------------------------------------------------------- F. handwritten items
test('公园 typo item has exactly one correct spelling', () => {
  const item = RAW_QUESTION_BANK.find(
    (q) => q.type === 'typo' && q.missing === '公园' && q.options.includes('公园'));
  assert.ok(item, '公园 item exists');
  assert.ok(!item.options.includes('公元'), '公元 (a real word) must not be a distractor');
  assert.ok(item.options.includes('工元'), 'replacement non-word distractor');
  assert.equal(item.options.filter((o) => o === item.missing).length, 1);
});

test('typo items that ask 书写正确 have only one real word', () => {
  // 融汇贯通 / 莫明其妙 / 锲而不捨 are listed as variant or traditional forms in
  // dictionaries, so they cannot be marked wrong by a "书写正确" question.
  const variants = ['融汇贯通', '莫明其妙', '锲而不捨', '契而不捨'];
  for (const q of RAW_QUESTION_BANK) {
    if (q.type !== 'typo') continue;
    for (const o of q.options) {
      assert.ok(!variants.includes(o), `“${o}” is a dictionary variant / traditional form`);
    }
  }
  const cases = [
    ['锲而不舍', ['挈而不舍', '锲尔不舍']],
    ['莫名其妙', ['莫鸣其妙']],
    ['融会贯通', ['容会贯通']],
  ];
  for (const [answer, added] of cases) {
    const item = RAW_QUESTION_BANK.find((q) => q.type === 'typo' && q.missing === answer);
    assert.ok(item, `${answer} item exists`);
    for (const a of added) assert.ok(item.options.includes(a), `${answer} keeps ${a}`);
  }
});

test('墨梅 line quotes the textbook version', () => {
  const item = RAW_QUESTION_BANK.find((q) => q.explanation.includes('墨梅'));
  assert.ok(item, '墨梅 item exists');
  assert.equal(item.prefix, '不要人夸颜色好，只留清气满');
  assert.equal(item.missing, '乾坤');
  assert.equal(item.suffix, '。');
});
