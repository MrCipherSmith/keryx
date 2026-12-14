# Keryx Review Continuity
Version: 1.1.0

Статус: **реализовано в ветке `feat/review-continuity-541` (Flow 541), не выпущено**. Карта проверок не означает, что полная приёмка завершена.

Цель: довести Auto до решения о публикации без ручного продления вычислений и показать, что произошло после Submit.

## Документы

- [Инструкция оператора](operator-guide.md) — запуск, Pause / Continue / Stop, лимиты, сверка публикации и откат.
- [PRD](prd.md) — R1–R8, пользователи и измерение результата.
- [Спецификация](specification.md) — контракты и AC1–AC8.
- [План реализации и карта проверок](implementation-plan.md#карта-проверок-flow-541) — AC1–AC13 Flow 541 и тестовые пути.

## Границы и связи
Включены Desktop, ACP, оркестратор, состояние раунда и общая защита Desktop/CLI от дублей. Не меняем обычный чат, не снимаем все ограничения, не разрешаем публикацию или merge самим выбором Auto. Связи: [Desktop Review v3](../keryx-desktop-review-v3/specification.md), [Managed Review](../managed-review-feedback-loop/README.md), [roadmap](../roadmap.md).
