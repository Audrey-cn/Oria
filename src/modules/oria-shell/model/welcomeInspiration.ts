import type { DreamSpark } from '../../../types/electron-api-features';
import type { WelcomeRecommendation } from './welcomeRecommendations';

const ignored = new Set(
  '建议 确认 检查 核对 查看 对照 改动 项目 内容 当前 是否 问题 工作 需要 最近 记录 可以 进行 测试 可能 the this that what when where how with have for review check changes about project should could would current file files'.split(
    ' '
  )
);
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
function terms(text: string) {
  return new Set(
    [...segmenter.segment(text.normalize('NFKC').toLowerCase())].flatMap(
      ({ segment, isWordLike }) =>
        isWordLike && segment.length >= 2 && !ignored.has(segment) ? [segment] : []
    )
  );
}

// Compare the question and its supporting sentence, not generic instructions in the draft.
export function chooseWelcomeInspiration(
  sparks: readonly DreamSpark[],
  cards: readonly WelcomeRecommendation[]
) {
  const topics = cards.map((card) => terms(card.title + ' ' + card.hint));
  return sparks.find((spark) => {
    if (
      spark.qualityVersion !== 1 ||
      !spark.insight?.trim() ||
      !spark.title?.trim() ||
      new Set(spark.linkedNodeIds).size < 2
    )
      return false;
    const idea = terms(spark.title + ' ' + spark.insight);
    return !topics.some((topic) => {
      const common = [...topic].filter((word) => idea.has(word));
      return (
        common.length >= 2 ||
        common.some((word) => word.length >= 5 || /\d/u.test(word)) ||
        (common.length > 0 && Math.min(idea.size, topic.size) <= 2)
      );
    });
  });
}
