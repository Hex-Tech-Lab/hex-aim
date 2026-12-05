/** Parent-facing copy for held intakes, in both chat languages. */

export type IntakeLang = 'en' | 'ar';

const COPY = {
  en: {
    ask: '<b>Which child is this worksheet for?</b>\nThis account has more than one child, so please choose before anything is saved.',
    remind: '<b>Still waiting:</b> which child is this worksheet for? Nothing has been saved yet.',
    cancel: 'Cancel',
    cancelled: 'Cancelled. Nothing was stored.',
    expired: '⚠️ <b>This confirmation has expired or was already used.</b>\nPlease resend the worksheet.',
    expiredNotice: '⚠️ <b>This worksheet was not saved.</b> No child was chosen in time.\nPlease resend it if you still want it saved.',
    notLinked: '⚠️ <b>That choice is not available for this account.</b>\nNothing was stored.',
    retry: '⚠️ <b>This worksheet could not be processed just now.</b>\nIt is still waiting. Please tap the child again to retry.',
    setupFailed: '⚠️ <b>This worksheet was not saved.</b> The bot could not start the child choice.\nPlease resend it.',
    deliveryFailed: '⚠️ <b>This worksheet was saved, but part of its reply could not be sent.</b>\nNothing needs to be resent. Please check the app for the result.',
    unassignedPages: (count: number) => `⚠️ <b>${count} page(s) were not saved.</b>\nThey could not be matched to a child. Please resend them with the child's full name on the first page.`,
  },
  ar: {
    ask: '<b>لأي طفل هذه الورقة؟</b>\nهذا الحساب يضم أكثر من طفل، لذلك يرجى الاختيار قبل حفظ أي شيء.',
    remind: '<b>ما زلنا بانتظار اختيارك:</b> لأي طفل هذه الورقة؟ لم يتم حفظ شيء بعد.',
    cancel: 'إلغاء',
    cancelled: 'تم الإلغاء. لم يتم حفظ أي شيء.',
    expired: '⚠️ <b>انتهت صلاحية هذا التأكيد أو تم استخدامه.</b>\nيرجى إعادة إرسال الورقة.',
    expiredNotice: '⚠️ <b>لم يتم حفظ هذه الورقة.</b> لم يتم اختيار طفل في الوقت المحدد.\nيرجى إعادة إرسالها إذا كنت تريد حفظها.',
    notLinked: '⚠️ <b>هذا الاختيار غير متاح لهذا الحساب.</b>\nلم يتم حفظ أي شيء.',
    retry: '⚠️ <b>تعذر معالجة هذه الورقة الآن.</b>\nما زالت بانتظار الاختيار. يرجى النقر على الطفل مرة أخرى للمحاولة.',
    setupFailed: '⚠️ <b>لم يتم حفظ هذه الورقة.</b> تعذر على البوت بدء اختيار الطفل.\nيرجى إعادة إرسالها.',
    deliveryFailed: '⚠️ <b>تم حفظ هذه الورقة، لكن تعذر إرسال جزء من ردها.</b>\nلا حاجة لإعادة الإرسال. يرجى مراجعة التطبيق للاطلاع على النتيجة.',
    unassignedPages: (count: number) => `⚠️ <b>لم يتم حفظ ${count} صفحة.</b>\nلم يتم ربطها بأي طفل. يرجى إعادة إرسالها مع الاسم الكامل للطفل في الصفحة الأولى.`,
  },
} as const;

export function intakeCopy(lang: IntakeLang) {
  return COPY[lang];
}
