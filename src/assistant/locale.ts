import { getLang } from '../i18n';
export const tr = (ru: string, en: string) => getLang() === 'ru' ? ru : en;
export function failure(error: unknown) {
  const reason = error instanceof Error ? error.message : '';
  switch (reason) {
    case '401': case '403': return tr('Проверьте вход и доступ к ассистенту.', 'Check your sign-in and assistant permissions.');
    case '409': return tr('Задание уже изменилось. Проверьте последнее сообщение.', 'Task changed. Check the latest message.');
    case 'claimed': return tr('Правку уже применяют. Проверьте исходное устройство.', 'Edit in progress. Check the original device.');
    case 'tab': return tr('Откройте исходную вкладку модели, чтобы применить правку.', 'Open the original model tab to apply this edit.');
    case '413': return tr('Снимок документа слишком большой для отправки.', 'Document snapshot too large to send.');
    case '429': return tr('Достигнут суточный лимит запросов.', 'Daily request limit reached.');
    case 'stale': return tr('Документ изменился. Отправьте запрос заново.', 'The document changed. Send your request again.');
    case 'conflict': return tr('Не удалось перестроить геометрию или решить ограничения.', 'Geometry or constraint solving failed.');
    case 'draft': return tr('Завершите текущую операцию или выберите управляющий размер эскиза.', 'Finish editing or select a driving sketch dimension.');
    case 'unchanged': return tr('Этот размер уже задан.', 'This dimension is already set.');
    case 'codex': return tr('Codex не завершил запрос. Повторите попытку или проверьте вход в CLI.', 'Codex did not complete the request. Retry or check CLI login.');
    default:
      if (error instanceof TypeError || error instanceof DOMException) return tr('Нет соединения с ассистентом.', 'Cannot reach the assistant.');
      if (error instanceof Error && error.name === 'ZodError') return tr('Предложенные операции не поддерживаются.', 'Unsupported operations.');
      return reason.slice(0, 400) || tr('Ошибка запроса', 'Request failed');
  }
}
