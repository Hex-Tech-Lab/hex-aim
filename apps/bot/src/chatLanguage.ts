import { redisKey } from '@hex-aim/core';
import type { IStoragePort } from '@hex-aim/types';

/** Chat language lookup, shared by handlers and jobs so neither layer imports the other. */
export async function getChatLanguage(storage: IStoragePort, chatId: string): Promise<'en' | 'ar'> {
  const redisStorage = storage as any;
  if (redisStorage.redis) {
    try {
      const val = await redisStorage.redis.get(redisKey(`user_lang:${chatId}`));
      if (val === 'ar' || val === '"ar"') return 'ar';
    } catch (err) {
      console.warn('[getChatLanguage] Error reading language from redis:', err);
    }
  }
  return 'en';
}
