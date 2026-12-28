// ダメージ計算エンジンのテスト。
// data/*.js はブラウザの <script> で読み込む前提のグローバル定義なので、
// vm のコンテキストに同じ順序で読み込んで検証する。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const context = vm.createContext({});
for (const file of ['data/pokemon-data.js', 'data/moves-data.js', 'data/damage-calc.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
}

// テスト用のポケモンと技（実データに依存しない固定値）
vm.runInContext(`
  const TEST_STATS = { hp: 100, atk: 100, def: 100, spa: 100, spd: 100, spe: 100 };
  POKEMON_DB[9001] = { name: "テスト攻撃役", types: ["ノーマル"], stats: TEST_STATS };
  POKEMON_DB[9002] = { name: "テスト受け役", types: ["でんき"], stats: TEST_STATS };
  POKEMON_DB[9003] = { name: "テストいわ", types: ["いわ"], stats: TEST_STATS };
  POKEMON_DB[9004] = { name: "テストこおり", types: ["こおり"], stats: TEST_STATS };
  POKEMON_DB[9005] = { name: "テストゴースト", types: ["ゴースト"], stats: TEST_STATS };
  const testMove = (type, category, power = 80) => ({ type, category, power, accuracy: 100, pp: 10, effect: "" });
  MOVES_DB["テスト物理"] = testMove("かくとう", "物理");
  MOVES_DB["テスト特殊"] = testMove("エスパー", "特殊");
  MOVES_DB["テスト一致"] = testMove("ノーマル", "物理");
  MOVES_DB["テスト変化"] = testMove("ノーマル", "変化", 0);
  MOVES_DB["テスト炎"] = testMove("ほのお", "特殊");
  MOVES_DB["テスト水"] = testMove("みず", "特殊");
`, context);

const call = (name, ...args) => {
  context.__args = args;
  return vm.runInContext(`${name}(...__args)`, context);
};
const calculateDamage = (params) => call('calculateDamage', params);
const base = { attackerPokemonId: 9001, defenderPokemonId: 9002, moveName: 'テスト物理' };
const special = { ...base, moveName: 'テスト特殊' };

test('calcStat / calcHP は既知の実数値と一致する', () => {
  // ガブリアス Lv50: 攻撃 種族値130・個体値31・努力値252・いじっぱり = 200
  assert.equal(call('calcStat', 130, 31, 252, 50, 1.1), 200);
  // ガブリアス Lv50: HP 種族値108・個体値31・努力値0 = 183
  assert.equal(call('calcHP', 108, 31, 0, 50), 183);
  // ヌケニンのHPは常に1
  assert.equal(call('calcHP', 1, 31, 252, 100), 1);
});

test('getNatureMod は上昇1.1 / 下降0.9 / 無補正1.0 を返す', () => {
  assert.equal(call('getNatureMod', 'いじっぱり', 'atk'), 1.1);
  assert.equal(call('getNatureMod', 'いじっぱり', 'spa'), 0.9);
  assert.equal(call('getNatureMod', 'いじっぱり', 'spe'), 1.0);
  assert.equal(call('getNatureMod', 'まじめ', 'atk'), 1.0);
  assert.equal(call('getNatureMod', '存在しない性格', 'atk'), 1.0);
});

test('タイプ相性は複合タイプで掛け合わせる', () => {
  assert.equal(call('getTypeEffectiveness', 'こおり', ['ドラゴン', 'じめん']), 4);
  assert.equal(call('getTypeEffectiveness', 'でんき', ['みず', 'じめん']), 0);
  assert.equal(call('getTypeEffectiveness', 'ほのお', ['みず']), 0.5);
  assert.equal(call('getTypeEffectiveness', 'ノーマル', ['ノーマル']), 1);
});

test('基本のダメージ計算（補正なし）', () => {
  // Lv50・攻撃120・防御120・威力80: floor(floor(22*80*120/120)/50)+2 = 37
  // 乱数85%〜100% → 31〜37、HP175
  const result = calculateDamage(base);
  assert.equal(result.attackStat, 120);
  assert.equal(result.defenseStat, 120);
  assert.equal(result.defenderHP, 175);
  assert.equal(result.min, 31);
  assert.equal(result.max, 37);
  assert.equal(result.effectiveness, 1);
});

test('タイプ一致・効果ばつぐん・無効を反映する', () => {
  assert.equal(calculateDamage({ ...base, moveName: 'テスト一致' }).max, Math.floor(37 * 1.5));

  const superEffective = calculateDamage({ ...base, defenderPokemonId: 9003 });
  assert.equal(superEffective.effectiveness, 2);
  assert.equal(superEffective.max, 74);
  assert.equal(superEffective.effectivenessText, '効果はばつぐんだ！');

  const immune = calculateDamage({ ...base, defenderPokemonId: 9005 });
  assert.equal(immune.effectiveness, 0);
  assert.equal(immune.max, 0);
});

test('変化技と存在しない入力', () => {
  assert.equal(calculateDamage({ ...base, moveName: 'テスト変化' }).max, 0);
  assert.equal(calculateDamage({ ...base, moveName: '存在しない技' }), null);
  assert.equal(calculateDamage({ ...base, attackerPokemonId: -1 }), null);
});

test('確定数は実際のHPと最小ダメージから求める', () => {
  try {
    for (let power = 10; power <= 250; power += 5) {
      context.__power = power;
      vm.runInContext('MOVES_DB["テスト物理"].power = __power', context);
      for (const hpEV of [0, 100, 252]) {
        const { guaranteed, min, defenderHP } = calculateDamage({
          ...base,
          defenderEV: { hp: hpEV, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
        });
        const label = `威力${power} HP努力値${hpEV}`;
        assert.ok(guaranteed * min >= defenderHP, `${label}: 確${guaranteed}発で倒しきれない`);
        assert.ok((guaranteed - 1) * min < defenderHP, `${label}: もっと少ない回数で倒せる`);
      }
    }
  } finally {
    vm.runInContext('MOVES_DB["テスト物理"].power = 80', context);
  }
});

test('ランク補正を反映する', () => {
  const plain = calculateDamage(base);
  assert.ok(calculateDamage({ ...base, attackerRankAtk: 2 }).max > plain.max);
  assert.ok(calculateDamage({ ...base, attackerRankAtk: -2 }).max < plain.max);
  assert.ok(calculateDamage({ ...base, defenderRankDef: 2 }).max < plain.max);
  assert.ok(calculateDamage({ ...base, defenderRankDef: -2 }).max > plain.max);
});

test('急所は防御側の上昇ランクと攻撃側の下降ランクだけを無視する', () => {
  const crit = calculateDamage({ ...base, isCritical: true });
  assert.equal(crit.max, Math.floor(37 * 1.5));

  // 無視されるもの
  assert.equal(calculateDamage({ ...base, isCritical: true, defenderRankDef: 6 }).max, crit.max);
  assert.equal(calculateDamage({ ...base, isCritical: true, attackerRankAtk: -6 }).max, crit.max);

  // 無視されないもの
  assert.ok(calculateDamage({ ...base, isCritical: true, defenderRankDef: -2 }).max > crit.max);
  assert.ok(calculateDamage({ ...base, isCritical: true, attackerRankAtk: 2 }).max > crit.max);
});

test('急所は壁を無視する。やけどは物理だけ半減する', () => {
  const plain = calculateDamage(base);
  assert.ok(calculateDamage({ ...base, isReflect: true }).max < plain.max);
  assert.equal(calculateDamage({ ...base, isLightScreen: true }).max, plain.max);

  const crit = calculateDamage({ ...base, isCritical: true });
  assert.equal(calculateDamage({ ...base, isCritical: true, isReflect: true }).max, crit.max);

  assert.equal(calculateDamage({ ...base, isBurned: true }).max, Math.floor(37 * 0.5));
  assert.equal(calculateDamage({ ...special, isBurned: true }).max, calculateDamage(special).max);
});

test('砂嵐はいわタイプの特防を、雪はこおりタイプの防御を1.5倍にする', () => {
  const rock = { defenderPokemonId: 9003 };
  const inSand = calculateDamage({ ...special, ...rock, weather: '砂嵐' });
  assert.equal(inSand.defenseStat, 180);
  assert.ok(inSand.max < calculateDamage({ ...special, ...rock }).max);
  // 物理技と、いわタイプ以外には影響しない
  assert.equal(calculateDamage({ ...base, ...rock, weather: '砂嵐' }).max, calculateDamage({ ...base, ...rock }).max);
  assert.equal(calculateDamage({ ...special, weather: '砂嵐' }).max, calculateDamage(special).max);

  const ice = { defenderPokemonId: 9004 };
  const inSnow = calculateDamage({ ...base, ...ice, weather: '雪' });
  assert.equal(inSnow.defenseStat, 180);
  assert.ok(inSnow.max < calculateDamage({ ...base, ...ice }).max);
  assert.equal(calculateDamage({ ...special, ...ice, weather: '雪' }).max, calculateDamage({ ...special, ...ice }).max);
});

test('晴れ・雨は ほのお / みず 技の威力を変える', () => {
  const fire = { ...base, moveName: 'テスト炎' };
  const water = { ...base, moveName: 'テスト水' };
  assert.equal(calculateDamage({ ...fire, weather: '晴れ' }).max, Math.floor(37 * 1.5));
  assert.equal(calculateDamage({ ...fire, weather: '雨' }).max, Math.floor(37 * 0.5));
  assert.equal(calculateDamage({ ...water, weather: '雨' }).max, Math.floor(37 * 1.5));
  assert.equal(calculateDamage({ ...water, weather: '晴れ' }).max, Math.floor(37 * 0.5));
});

test('持ち物の補正を反映する', () => {
  const plain = calculateDamage(base);
  assert.equal(calculateDamage({ ...base, attackerItem: 'こだわりハチマキ' }).attackStat, 180);
  assert.equal(calculateDamage({ ...base, attackerItem: 'くろおび' }).max, Math.floor(plain.max * 1.2));
  assert.equal(calculateDamage({ ...special, defenderItem: 'とつげきチョッキ' }).defenseStat, 180);
  assert.equal(calculateDamage({ ...base, attackerItem: '存在しない持ち物' }).max, plain.max);
});

test('個体値の逆算', () => {
  const hp = call('calcHP', 108, 31, 0, 50);
  assert.ok(call('reverseCalcHPIV', 108, hp, 0, 50).values.includes(31));
  assert.equal(call('reverseCalcHPIV', 108, 9999, 0, 50), null);

  const atk = call('calcStat', 130, 31, 252, 50, 1.1);
  assert.ok(call('reverseCalcStatIV', 130, atk, 252, 50, 1.1).values.includes(31));
});

test('すばやさは ランク → 持ち物 の順に補正する', () => {
  // ガブリアス（445）Lv50 最速: 169
  assert.equal(call('calcSpeedStat', 445, 50, 'ようき', 31, 252, 0, 'なし'), 169);
  assert.equal(call('calcSpeedStat', 445, 50, 'ようき', 31, 252, 0, 'こだわりスカーフ'), 253);
  assert.equal(call('calcSpeedStat', 445, 50, 'ようき', 31, 252, 1, 'なし'), 253);
  assert.equal(call('calcSpeedStat', 445, 50, 'ようき', 31, 252, -1, 'なし'), 112);
  assert.equal(call('calcSpeedStat', -1, 50, 'ようき', 31, 252, 0, 'なし'), 0);
});

test('実データの整合性: タイプと技の分類が定義済み', () => {
  const problems = vm.runInContext(`
    (() => {
      const problems = [];
      for (const [id, p] of Object.entries(POKEMON_DB)) {
        for (const type of p.types) if (!ALL_TYPES.includes(type)) problems.push(id + ': 不明なタイプ ' + type);
      }
      for (const [name, m] of Object.entries(MOVES_DB)) {
        if (!ALL_TYPES.includes(m.type)) problems.push(name + ': 不明なタイプ ' + m.type);
        if (!["物理", "特殊", "変化"].includes(m.category)) problems.push(name + ': 不明な分類 ' + m.category);
      }
      return problems;
    })()
  `, context);
  assert.deepEqual([...problems], []);
});
