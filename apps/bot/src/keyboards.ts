import { publicUrl } from './publicUrl.js';

/**
 * Console web-app button. The URL is a getter, so it is read from settings (`public.base_url`) at send time,
 * after the Worker bindings are applied. JSON.stringify calls the getter, so the Telegram payload is unchanged.
 */
const consoleButton = (text: string) => ({
  text,
  get web_app() {
    return { url: publicUrl('') };
  },
});

export const PERSISTENT_REPLY_KEYBOARD_EN = {
  keyboard: [
    [
      { text: '🎛️ Menu' },
      { text: '📊 Progress' },
      { text: '🌐 العربية 🇪🇬' },
      consoleButton('📱 Console'),
    ]
  ],
  resize_keyboard: true,
  is_persistent: true,
};

export const PERSISTENT_REPLY_KEYBOARD_AR = {
  keyboard: [
    [
      { text: '🎛️ القائمة' },
      { text: '📊 التقدم' },
      { text: '🌐 English 🇬🇧' },
      consoleButton('📱 لوحة التحكم'),
    ]
  ],
  resize_keyboard: true,
  is_persistent: true,
};

export const PERSISTENT_REPLY_KEYBOARD = PERSISTENT_REPLY_KEYBOARD_EN;
