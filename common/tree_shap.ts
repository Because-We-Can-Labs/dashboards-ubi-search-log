/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * SHAP values of an XGBoost model saved with save_raw('json') (opensearch-ltr's
 * model/xgboost+json+raw), by path-dependent TreeSHAP: Lundberg et al., "Consistent
 * Individualized Feature Attribution for Tree Ensembles" (2018), Algorithm 2.
 * The values plus the base add up to the model's raw output (margin).
 */

export interface RawTree {
  left_children: number[];
  right_children: number[];
  split_indices: number[];
  split_conditions: number[];
  default_left: Array<number | boolean>;
  base_weights: number[];
  sum_hessian: number[]; // the cover of each node
}

export interface RawXgboost {
  learner: {
    feature_names?: string[];
    learner_model_param: { base_score: string };
    objective: { name: string };
    gradient_booster: { name?: string; model: { trees: RawTree[] } };
  };
}

// objectives whose score is the raw sum of trees: their SHAP values add up to the score itself
const IDENTITY = new Set([
  'rank:pairwise',
  'rank:ndcg',
  'rank:map',
  'reg:squarederror',
  'reg:linear',
]);

/** Whether this model's scores can be split by feature here, and why not if they can't. */
export function xgboostUnsupported(m: RawXgboost): string | null {
  if (m.learner.gradient_booster.name && m.learner.gradient_booster.name !== 'gbtree')
    return `booster ${m.learner.gradient_booster.name}`;
  if (!IDENTITY.has(m.learner.objective.name)) return `objective ${m.learner.objective.name}`;
  return null;
}

// "5E-1" in XGBoost 1.x, "[5E-1]" from 2.x
export const baseScore = (m: RawXgboost) =>
  Number(m.learner.learner_model_param.base_score.replace(/[[\]]/g, ''));

const isLeaf = (t: RawTree, n: number) => t.left_children[n] === -1;

/** The child a value goes to; a missing (NaN) value follows the node's default direction. */
function next(t: RawTree, n: number, x: number[]) {
  const v = x[t.split_indices[n]];
  const left = Number.isNaN(v) ? Boolean(t.default_left[n]) : v < t.split_conditions[n];
  return left ? t.left_children[n] : t.right_children[n];
}

/** The tree's output for x. */
export function predictTree(t: RawTree, x: number[]) {
  let n = 0;
  while (!isLeaf(t, n)) n = next(t, n, x);
  return t.base_weights[n];
}

/** The tree's mean output over its training data, leaves weighted by cover. */
export function expectedValue(t: RawTree, n = 0): number {
  if (isLeaf(t, n)) return t.base_weights[n];
  const l = t.left_children[n];
  const r = t.right_children[n];
  return (
    (expectedValue(t, l) * t.sum_hessian[l] + expectedValue(t, r) * t.sum_hessian[r]) /
    t.sum_hessian[n]
  );
}

interface PathElement {
  feature: number;
  zero: number; // share of the paths through here when the feature is unknown
  one: number; // 1 when x goes this way, 0 when it doesn't
  weight: number;
}

function extend(path: PathElement[], zero: number, one: number, feature: number) {
  const d = path.length;
  path.push({ feature, zero, one, weight: d === 0 ? 1 : 0 });
  for (let i = d - 1; i >= 0; i--) {
    path[i + 1].weight += (one * path[i].weight * (i + 1)) / (d + 1);
    path[i].weight = (zero * path[i].weight * (d - i)) / (d + 1);
  }
}

function unwind(path: PathElement[], k: number) {
  const d = path.length - 1;
  const { one, zero } = path[k];
  let nextOne = path[d].weight;
  for (let i = d - 1; i >= 0; i--) {
    if (one !== 0) {
      const tmp = path[i].weight;
      path[i].weight = (nextOne * (d + 1)) / ((i + 1) * one);
      nextOne = tmp - (path[i].weight * zero * (d - i)) / (d + 1);
    } else {
      path[i].weight = (path[i].weight * (d + 1)) / (zero * (d - i));
    }
  }
  for (let i = k; i < d; i++) {
    path[i] = { ...path[i + 1], weight: path[i].weight };
  }
  path.pop();
}

function unwoundSum(path: PathElement[], k: number) {
  const d = path.length - 1;
  const { one, zero } = path[k];
  let nextOne = path[d].weight;
  let total = 0;
  for (let i = d - 1; i >= 0; i--) {
    if (one !== 0) {
      const tmp = nextOne / ((i + 1) * one);
      total += tmp;
      nextOne = path[i].weight - tmp * zero * (d - i);
    } else {
      total += path[i].weight / (zero * (d - i));
    }
  }
  return total * (d + 1);
}

function recurse(
  t: RawTree,
  x: number[],
  phi: number[],
  n: number,
  parent: PathElement[],
  zero: number,
  one: number,
  feature: number
) {
  const path = parent.map((e) => ({ ...e }));
  extend(path, zero, one, feature);
  if (isLeaf(t, n)) {
    for (let i = 1; i < path.length; i++) {
      const w = unwoundSum(path, i);
      phi[path[i].feature] += w * (path[i].one - path[i].zero) * t.base_weights[n];
    }
    return;
  }
  const split = t.split_indices[n];
  const hot = next(t, n, x);
  const cold = hot === t.left_children[n] ? t.right_children[n] : t.left_children[n];
  let inZero = 1;
  let inOne = 1;
  // a feature already split on above: undo its earlier extension, carry its fractions
  const k = path.findIndex((e, i) => i > 0 && e.feature === split);
  if (k > 0) {
    inZero = path[k].zero;
    inOne = path[k].one;
    unwind(path, k);
  }
  const cover = t.sum_hessian[n];
  recurse(t, x, phi, hot, path, (inZero * t.sum_hessian[hot]) / cover, inOne, split);
  recurse(t, x, phi, cold, path, (inZero * t.sum_hessian[cold]) / cover, 0, split);
}

/** One tree's SHAP values for x, one per feature. */
export function treeShap(t: RawTree, x: number[]) {
  const phi = new Array(x.length).fill(0);
  recurse(t, x, phi, 0, [], 1, 1, -1);
  return phi;
}

/**
 * The model's SHAP values for x (NaN for a missing value): base is the expected output,
 * contributions one per feature; base + their sum is the model's output for x.
 */
export function xgboostShap(m: RawXgboost, x: number[]) {
  const trees = m.learner.gradient_booster.model.trees;
  const contributions = new Array(x.length).fill(0);
  let base = baseScore(m);
  for (const t of trees) {
    base += expectedValue(t);
    treeShap(t, x).forEach((v, i) => (contributions[i] += v));
  }
  const output = trees.reduce((a, t) => a + predictTree(t, x), baseScore(m));
  return { base, contributions, output };
}
