/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { RawTree, RawXgboost, treeShap, xgboostShap, xgboostUnsupported } from './tree_shap';

// a seeded random full tree over `features` features, in XGBoost's raw JSON layout
function randomTree(seed: number, depth: number, features: number): RawTree {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
  const t: RawTree = {
    left_children: [],
    right_children: [],
    split_indices: [],
    split_conditions: [],
    default_left: [],
    base_weights: [],
    sum_hessian: [],
  };
  const build = (d: number): number => {
    const n = t.left_children.length;
    t.left_children.push(-1);
    t.right_children.push(-1);
    t.split_indices.push(0);
    t.split_conditions.push(0);
    t.default_left.push(rnd() < 0.5 ? 1 : 0);
    t.base_weights.push(rnd() * 2 - 1);
    t.sum_hessian.push(0);
    if (d < depth) {
      t.split_indices[n] = Math.floor(rnd() * features);
      t.split_conditions[n] = rnd();
      t.left_children[n] = build(d + 1);
      t.right_children[n] = build(d + 1);
      t.sum_hessian[n] = t.sum_hessian[t.left_children[n]] + t.sum_hessian[t.right_children[n]];
    } else {
      t.sum_hessian[n] = 1 + rnd() * 10;
    }
    return n;
  };
  build(0);
  return t;
}

// E[f(x) | the features in `known`], unknown splits averaged by cover: what TreeSHAP explains
function conditional(t: RawTree, x: number[], known: Set<number>, n = 0): number {
  if (t.left_children[n] === -1) return t.base_weights[n];
  const f = t.split_indices[n];
  const l = t.left_children[n];
  const r = t.right_children[n];
  if (known.has(f)) {
    const v = x[f];
    const left = Number.isNaN(v) ? Boolean(t.default_left[n]) : v < t.split_conditions[n];
    return conditional(t, x, known, left ? l : r);
  }
  return (
    (conditional(t, x, known, l) * t.sum_hessian[l] +
      conditional(t, x, known, r) * t.sum_hessian[r]) /
    t.sum_hessian[n]
  );
}

// exact Shapley values by enumerating every subset of the other features
function bruteShapley(t: RawTree, x: number[]) {
  const m = x.length;
  const fact = (k: number): number => (k <= 1 ? 1 : k * fact(k - 1));
  const subsets = (items: number[]): number[][] =>
    items.reduce<number[][]>((acc, f) => [...acc, ...acc.map((sub) => [...sub, f])], [[]]);
  return x.map((_, i) => {
    let phi = 0;
    for (const sub of subsets([...Array(m).keys()].filter((j) => j !== i))) {
      const known = new Set(sub);
      const w = (fact(known.size) * fact(m - known.size - 1)) / fact(m);
      const without = conditional(t, x, known);
      known.add(i);
      phi += w * (conditional(t, x, known) - without);
    }
    return phi;
  });
}

describe('TreeSHAP', () => {
  it('matches exact Shapley values on random trees, repeated features and missing values', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const t = randomTree(seed, 4, 3); // 15 splits over 3 features: features repeat on paths
      const x = [((seed * 7) % 10) / 10, ((seed * 3) % 10) / 10, seed % 4 ? (seed % 10) / 10 : NaN];
      const got = treeShap(t, x);
      bruteShapley(t, x).forEach((want, i) => expect(got[i]).toBeCloseTo(want, 9));
    }
  });

  it('adds up to the model output, from the base score plus each tree mean', () => {
    const model: RawXgboost = {
      learner: {
        learner_model_param: { base_score: '[5E-1]' },
        objective: { name: 'rank:pairwise' },
        gradient_booster: {
          name: 'gbtree',
          model: { trees: [randomTree(3, 3, 2), randomTree(9, 2, 2)] },
        },
      },
    };
    const { base, contributions, output } = xgboostShap(model, [0.2, 0.7]);
    expect(base + contributions[0] + contributions[1]).toBeCloseTo(output, 9);
    expect(xgboostUnsupported(model)).toBeNull();
    model.learner.objective.name = 'binary:logistic';
    expect(xgboostUnsupported(model)).toBe('objective binary:logistic');
  });
});
