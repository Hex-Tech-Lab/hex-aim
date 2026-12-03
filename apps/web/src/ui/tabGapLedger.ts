import { getStudentRegistry } from '@hex-aim/core';
import { defaultStudentId } from '../studentContext.js';
import { escapeHtml, jsonForScript } from './escape.js';

export function renderGapLedgerTab(): string {
  const reg = getStudentRegistry();
  const ids = reg.ids();
  const s1Id = defaultStudentId();
  const s1Raw = reg.displayName(s1Id);
  const s1ArRaw = reg.displayNameAr(s1Id);
  const s1Name = escapeHtml(s1Raw);
  const s2Id = ids.find((id) => id !== s1Id);
  const s2Raw = s2Id ? reg.displayName(s2Id) : '';
  const s2ArRaw = s2Id ? reg.displayNameAr(s2Id) : '';
  const s2Name = escapeHtml(s2Raw);
  const s1Ar = escapeHtml(s1ArRaw);
  const s2Ar = escapeHtml(s2ArRaw);

  const decaySubtitle = s2Id
    ? `Mathematical retention modeling adjusted for ${s1Name} (ADHD visual anchor half-life: 6.2d) vs ${s2Name} (rapid consolidation: 8.8d).`
    : `Mathematical retention modeling adjusted for ${s1Name} (ADHD visual anchor half-life: 6.2d).`;

  const decayCard2 = s2Id ? `
        <div style="background: rgba(245, 158, 11, 0.08); border: 1px solid rgba(245, 158, 11, 0.25); border-radius: 8px; padding: 12px;">
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <strong style="color: #f59e0b; font-size: 0.85rem;">👧 ${s2Name} • Sound Wave Pitch</strong>
            <span class="badge badge-yellow" style="font-size: 10px;">Stabilizing (74%)</span>
          </div>
          <div style="font-size: 0.8rem; color: var(--text-muted, #94a3b8); margin-top: 6px;">
            Last practiced: 8 days ago. Retention at 74%. <strong>5 days until review threshold</strong>.
          </div>
          <div style="margin-top: 8px; display: flex; justify-content: space-between; align-items: center;">
            <span style="font-size: 0.75rem; color: #94a3b8;">Accommodation: 12m Review Drill</span>
            <a href="/api/template/sci-w8/pdf" target="_blank" class="btn btn-outline" style="padding: 4px 8px; font-size: 11px; margin: 0; width: auto;">⚡ Queue Drill</a>
          </div>
        </div>` : '';

  const alertCard1 = escapeHtml(jsonForScript(`Session initialized: ${s1Raw} guiding ${s2Raw} on Sound Waves (8 mins)`));
  const alertCard2 = escapeHtml(jsonForScript(`Session initialized: ${s2Raw} guiding ${s1Raw} on Column Decomposition (8 mins)`));

  const siblingSection = s2Id ? `
    <!-- Wave 25: Sibling Cross-Teaching Collaboration Mode -->
    <div class="card" style="border-left: 4px solid var(--accent-cyan, #06b6d4); margin-bottom: 24px;">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px;">
        <div style="display: flex; align-items: center; gap: 8px;">
          <span style="font-size: 1.25rem;">👭</span>
          <div>
            <h3 style="margin: 0; font-size: 0.95rem; font-weight: 700; color: var(--text-primary, #f1f5f9);">
              <span class="lang-en-only">Wave 25: Sibling Cross-Teaching Collaboration Mode (${s1Name} ⇄ ${s2Name})</span>
              <span class="lang-ar-only">المرحلة ٢٥: نمط التعلم التبادلي بين الشقيقتين (${s1Ar} ⇄ ${s2Ar})</span>
            </h3>
            <p style="margin: 2px 0 0 0; font-size: 0.8rem; color: var(--text-muted, #94a3b8);">
              <span class="lang-en-only">Reciprocal peer-to-peer Socratic discovery cards pairing complementary cognitive profiles.</span>
              <span class="lang-ar-only">بطاقات الاستكشاف السقراطي التبادلي المنسقة بين نقاط القوة المعرفية المتكاملة لكلتا الأختين.</span>
            </p>
          </div>
        </div>
        <span class="badge badge-cyan" style="font-size: 11px;">
          <span class="lang-en-only">Active Reciprocal Pairing</span>
          <span class="lang-ar-only">إقران تبادلي نشط</span>
        </span>
      </div>

      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 14px;">
        <!-- Card 1: Slot 1 teaches Slot 2 Science -->
        <div style="background: rgba(6, 182, 212, 0.06); border: 1px solid rgba(6, 182, 212, 0.25); border-radius: 8px; padding: 14px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
            <strong style="color: #06b6d4; font-size: 0.88rem;">
              <span class="lang-en-only">🔬 ${s1Name} (Tutor) ➔ ${s2Name} (Learner)</span>
              <span class="lang-ar-only">🔬 ${s1Ar} (المعلمة) ➔ ${s2Ar} (المتعلمة)</span>
            </strong>
            <span class="badge badge-cyan" style="font-size: 10px;">
              <span class="lang-en-only">8m Micro-Sprint</span>
              <span class="lang-ar-only">تمرين مكثف ٨ دقائق</span>
            </span>
          </div>
          <div class="lang-en-only" style="font-size: 0.82rem; font-weight: 600; color: var(--text-primary, #f1f5f9); margin-bottom: 6px;">
            Sound Wave Transmission & Vacuum Jar Experiment
          </div>
          <div class="lang-ar-only" style="font-size: 0.82rem; font-weight: 600; color: var(--text-primary, #f1f5f9); margin-bottom: 6px;">
            انتقال الموجات الصوتية وتجربة الناقوس المفرغ من الهواء
          </div>
          <div style="font-size: 0.78rem; color: var(--text-muted, #94a3b8); margin-bottom: 8px; line-height: 1.4;">
            <div class="lang-en-only">
              <strong>Hook Prompt:</strong> "Can an alarm clock be heard ringing in outer space where there is no air at all? Why or why not?"
            </div>
            <div class="lang-ar-only">
              <strong style="color: #06b6d4;">سؤال الاستكشاف:</strong> "هل يمكن سماع رنين المنبه في الفضاء الخارجي حيث لا يوجد هواء على الإطلاق؟ ولماذا؟"
            </div>
          </div>
          <div style="font-size: 0.76rem; background: rgba(0,0,0,0.2); border-radius: 4px; padding: 6px 8px; color: #cbd5e1; margin-bottom: 10px;">
            <span class="lang-en-only">🧩 <strong>Guided Analogy:</strong> Falling dominoes wave. Particles must collide to carry vibration.</span>
            <span class="lang-ar-only">🧩 <strong>التمثيل التوضيحي:</strong> موجة الدومينو المتساقطة. تتصادم الجزيئات لنقل الاهتزازات.</span>
          </div>
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <span style="font-size: 0.74rem; color: #10b981;">
              <span class="lang-en-only">✓ Mastery Gain: +15 pts</span>
              <span class="lang-ar-only">✓ مكسب الإتقان: +١٥ نقطة</span>
            </span>
            <button class="btn btn-outline" style="padding: 4px 10px; font-size: 11px; margin: 0; width: auto;" onclick="alert(${alertCard1})">
              <span class="lang-en-only">▶ Launch Dialogue</span>
              <span class="lang-ar-only">▶ بدء الحوار</span>
            </button>
          </div>
        </div>

        <!-- Card 2: Slot 2 teaches Slot 1 Maths -->
        <div style="background: rgba(168, 85, 247, 0.06); border: 1px solid rgba(168, 85, 247, 0.25); border-radius: 8px; padding: 14px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
            <strong style="color: #a855f7; font-size: 0.88rem;">
              <span class="lang-en-only">📐 ${s2Name} (Tutor) ➔ ${s1Name} (Learner)</span>
              <span class="lang-ar-only">📐 ${s2Ar} (المعلمة) ➔ ${s1Ar} (المتعلمة)</span>
            </strong>
            <span class="badge badge-purple" style="font-size: 10px;">
              <span class="lang-en-only">8m ADHD Sprint</span>
              <span class="lang-ar-only">تمرين تركيز ٨ دقائق</span>
            </span>
          </div>
          <div class="lang-en-only" style="font-size: 0.82rem; font-weight: 600; color: var(--text-primary, #f1f5f9); margin-bottom: 6px;">
            Column Subtraction & Empty Tens Zero Decomposition
          </div>
          <div class="lang-ar-only" style="font-size: 0.82rem; font-weight: 600; color: var(--text-primary, #f1f5f9); margin-bottom: 6px;">
            الطرح بالأعمدة وتفكيك الصفر في خانة العشرات الخالية
          </div>
          <div style="font-size: 0.78rem; color: var(--text-muted, #94a3b8); margin-bottom: 8px; line-height: 1.4;">
            <div class="lang-en-only">
              <strong>Hook Prompt:</strong> "If we calculate 503 - 247, and ones needs more units, but tens has 0, where do we go first?"
            </div>
            <div class="lang-ar-only">
              <strong style="color: #a855f7;">سؤال الاستكشاف:</strong> "إذا أردنا حساب ٥٠٣ - ٢٤٧، وخانة الآحاد تحتاج للمزيد، ولكن خانة العشرات صفر، إلى أين نذهب أولاً؟"
            </div>
          </div>
          <div style="font-size: 0.76rem; background: rgba(0,0,0,0.2); border-radius: 4px; padding: 6px 8px; color: #cbd5e1; margin-bottom: 10px;">
            <span class="lang-en-only">💷 <strong>Guided Analogy:</strong> Money exchange: trade £100 note for ten £10s, then trade one £10 for coins.</span>
            <span class="lang-ar-only">💷 <strong>التمثيل التوضيحي:</strong> تبديل العملات: استبدال ورقة ١٠٠ جنيه بـ ١٠ ورقات من فئة ١٠ جنيهات، ثم استبدال إحداها بقطع معدنية.</span>
          </div>
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <span style="font-size: 0.74rem; color: #10b981;">
              <span class="lang-en-only">✓ Mastery Gain: +18 pts</span>
              <span class="lang-ar-only">✓ مكسب الإتقان: +١٨ نقطة</span>
            </span>
            <button class="btn btn-outline" style="padding: 4px 10px; font-size: 11px; margin: 0; width: auto;" onclick="alert(${alertCard2})">
              <span class="lang-en-only">▶ Launch Dialogue</span>
              <span class="lang-ar-only">▶ بدء الحوار</span>
            </button>
          </div>
        </div>
      </div>
    </div>` : '';

  const s2LedgerRows = s2Id ? `
          <tr>
            <td><strong>${s2Name}</strong></td>
            <td><code>Y4.MATH.NPV.5DIGIT_ORDERING</code></td>
            <td><code>ERR_SHARED_PREFIX_ORDERING</code></td>
            <td>Difficulty sequencing 5-digit numbers that share leading digits</td>
            <td>1x</td>
            <td><span class="badge badge-orange">Active Priority</span></td>
          </tr>
          <tr>
            <td><strong>${s2Name}</strong></td>
            <td><code>Y4.MATH.NPV.NUMBER_LINE_SCALES</code></td>
            <td><code>ERR_INTERVAL_DECODE</code></td>
            <td>Counting tick marks by 1s instead of decoding jump size (+2, +5, +10)</td>
            <td>1x</td>
            <td><span class="badge badge-yellow">Progressing</span></td>
          </tr>
          <tr>
            <td><strong>${s2Name}</strong></td>
            <td><code>Y4.MATH.NPV.CROSSING_ZERO</code></td>
            <td><code>ERR_FENCEPOST_COUNT</code></td>
            <td>Counting the starting tick mark instead of jumps across zero bridge</td>
            <td>1x</td>
            <td><span class="badge badge-yellow">Progressing</span></td>
          </tr>` : '';

  const peerScriptLine = s2Id
    ? `<li>"Read that number backwards to your sister ${s2Name} and tell me what value is in the tens column."</li>`
    : `<li>"Read that number backwards aloud and tell me what value is in the tens column."</li>`;

  return `  <!-- TAB 2: Cognitive Gap Ledger & Socratic Guidance -->
  <div id="tab-gap-ledger" class="tab-pane">
    <div class="grid-metrics">
      <div class="metric-card m-orange">
        <div class="title">Active Priority (🟠)</div>
        <div class="value">2</div>
        <div class="desc">Active cognitive bottlenecks</div>
      </div>
      <div class="metric-card m-yellow">
        <div class="title">Progressing (🟡)</div>
        <div class="value">3</div>
        <div class="desc">Stabilizing under rush/pressure</div>
      </div>
      <div class="metric-card m-green">
        <div class="title">Mastered (🟢)</div>
        <div class="value">14</div>
        <div class="desc">Fully resolved curriculum targets</div>
      </div>
      <div class="metric-card m-cyan">
        <div class="title">Dedup Gate Savings (🛡️)</div>
        <div class="value">9,600</div>
        <div class="desc">Tokens saved via duplicate test interception</div>
      </div>
    </div>

    <!-- Wave 22: Predictive Cognitive Mastery Decay Warnings -->
    <div class="card" style="border-left: 4px solid var(--accent-orange, #f97316); margin-bottom: 24px;">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
        <div style="display: flex; align-items: center; gap: 8px;">
          <span style="font-size: 1.2rem;">⏳</span>
          <div>
            <h3 style="margin: 0; font-size: 0.95rem; font-weight: 700; color: var(--text-primary, #f1f5f9);">Wave 22: Predictive Mastery Decay Warnings (Ebbinghaus Spaced Repetition)</h3>
            <p style="margin: 2px 0 0 0; font-size: 0.8rem; color: var(--text-muted, #94a3b8);">${decaySubtitle}</p>
          </div>
        </div>
        <span class="badge badge-orange" style="font-size: 11px;">Active Ebbinghaus Guard</span>
      </div>

      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-top: 8px;">
        <div style="background: rgba(249, 115, 22, 0.08); border: 1px solid rgba(249, 115, 22, 0.25); border-radius: 8px; padding: 12px;">
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <strong style="color: #f97316; font-size: 0.85rem;">👧 ${s1Name} • Sound Transmission</strong>
            <span class="badge badge-orange" style="font-size: 10px;">Vulnerable (68%)</span>
          </div>
          <div style="font-size: 0.8rem; color: var(--text-muted, #94a3b8); margin-top: 6px;">
            Last practiced: 10 days ago. Predicted retention down to 68%. <strong>3 days until critical (&lt;60%)</strong>.
          </div>
          <div style="margin-top: 8px; display: flex; justify-content: space-between; align-items: center;">
            <span style="font-size: 0.75rem; color: #94a3b8;">Accommodation: 8m Visual Micro-Sprint</span>
            <a href="/api/template/sci-w8/pdf" target="_blank" class="btn" style="padding: 4px 8px; font-size: 11px; margin: 0; width: auto;">⚡ Launch Booster</a>
          </div>
        </div>
${decayCard2}
      </div>
    </div>
${siblingSection}


    <div class="card">
      <div class="card-header">
        <h2>Detailed Cognitive Gap Ledger (All Students)</h2>
        <div style="display: flex; gap: 8px;">
          <a href="/sprint/preview" target="_blank" class="btn" style="width: auto; margin-top: 0;">📄 Open 4-Page Sprint</a>
          <a href="/guide/preview" target="_blank" class="btn btn-outline" style="width: auto; margin-top: 0;">🧭 Parent Socratic Guide</a>
        </div>
      </div>

      <table>
        <thead>
          <tr>
            <th>Student</th>
            <th>Concept Code</th>
            <th>Error Class</th>
            <th>Pedagogical Description</th>
            <th>Recurrence</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><strong>${s1Name}</strong></td>
            <td><code>Y4.MATH.NPV.EMPTY_COLUMNS</code></td>
            <td><code>ERR_PHANTOM_ZERO</code></td>
            <td>Omits zero in unmentioned place-value rooms (writes 24,16 for 24,106)</td>
            <td>3x</td>
            <td><span class="badge badge-orange">Active Priority</span></td>
          </tr>
          <tr>
            <td><strong>${s1Name}</strong></td>
            <td><code>Y4.MATH.NPV.NEGATIVE_NUMBERS</code></td>
            <td><code>ERR_NEGATIVE_MAGNITUDE_INVERSION</code></td>
            <td>Orders -4°C as warmer than -1°C</td>
            <td>2x</td>
            <td><span class="badge badge-yellow">Progressing</span></td>
          </tr>
          <tr>
            <td><strong>${s1Name}</strong></td>
            <td><code>Y4.MATH.NPV.WRITING_NUMBERS</code></td>
            <td><code>ERR_TRANSPOSITION</code></td>
            <td>Transposing digits under time pressure (writes 03 for thirty)</td>
            <td>2x</td>
            <td><span class="badge badge-yellow">Progressing</span></td>
          </tr>
${s2LedgerRows}
        </tbody>
      </table>
    </div>

    <!-- Socratic Dialogue Guidance -->
    <div class="card">
      <div class="card-header">
        <h2>🧭 Socratic Dialogue Scripts for Dad</h2>
        <span class="badge badge-purple">Pedagogical Blueprint</span>
      </div>
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px;">
        <div style="background: #1e293b; padding: 16px; border-radius: 8px;">
          <div style="font-weight: 700; color: var(--green); margin-bottom: 6px;">🟢 Say This (Socratic Questioning):</div>
          <ul style="padding-left: 18px; font-size: 13px; color: #cbd5e1; display: flex; flex-direction: column; gap: 6px;">
            <li>"If there are NO hundreds mentioned in 24 thousand and sixteen, what room guardian stays in that chair?"</li>
            <li>"Think of our elevator underwater: does going deeper from -1°C to -4°C make you feel colder or warmer?"</li>
            ${peerScriptLine}
          </ul>
        </div>
        <div style="background: #1e293b; padding: 16px; border-radius: 8px;">
          <div style="font-weight: 700; color: var(--red); margin-bottom: 6px;">🔴 Avoid Saying (Working Memory Killers):</div>
          <ul style="padding-left: 18px; font-size: 13px; color: #cbd5e1; display: flex; flex-direction: column; gap: 6px;">
            <li>"No, you forgot the zero again, write a zero right there." (Destroys self-monitoring)</li>
            <li>"Hurry up, we have two minutes left!" (Induces transposition spike under ADHD pressure)</li>
            <li>"Why did you write 4 instead of 1?" (Creates cognitive freeze instead of visualization)</li>
          </ul>
        </div>
      </div>
    </div>

    <!-- Wave 21: Interactive Socratic Audio Coaching Player & Voice Diagnostic Evaluation -->
    <div class="card" style="margin-top: 24px;">
      <div class="card-header">
        <div>
          <h2>🎙️ Interactive Socratic Audio Player & Voice Drill Evaluation</h2>
          <div style="font-size: 12px; color: var(--muted);">Wave 21: Pure Vanilla JS Web Audio API & Diagnostic Reflection Engine (Zero JSX • Zero SSE)</div>
        </div>
        <div class="language-pill-group" style="display: flex; gap: 8px;">
          <button class="filter-pill active" id="btn-socratic-lang-en" onclick="setSocraticAudioLang('en')">🇬🇧 English Voice</button>
          <button class="filter-pill" id="btn-socratic-lang-ar" onclick="setSocraticAudioLang('ar')">🇪🇬 Egyptian Arabic</button>
        </div>
      </div>

      <!-- Socratic Audio Player Console -->
      <div class="socratic-player-box" style="background: rgba(15, 23, 42, 0.5); border: 1px solid var(--border); border-radius: 8px; padding: 18px; margin-bottom: 20px;">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 12px; margin-bottom: 14px;">
          <div>
            <div style="font-weight: 700; color: var(--astryx-text-contrast); font-size: 14px;" id="socratic-prompt-title">
              Prompt 1: Place Value Room Guard (Hundreds Chair)
            </div>
            <div style="font-size: 12.5px; color: var(--muted); margin-top: 4px;" id="socratic-prompt-text">
              Ask ${s1Name}: "If there are zero hundreds in 24,106, who is guarding the hundreds chair? Can the thousands room simply crash into the tens room?"
            </div>
          </div>
          <span class="badge badge-cyan" id="socratic-student-target">Target: ${s1Name} (Y4)</span>
        </div>

        <!-- Canvas Waveform & Controls Bar -->
        <div style="display: flex; align-items: center; gap: 16px; flex-wrap: wrap;">
          <button class="btn btn-sm" id="btn-socratic-play-pause" onclick="toggleSocraticAudioPlayback()" style="width: auto; min-width: 110px; margin: 0;">
            ▶️ Play Hint
          </button>
          
          <div style="flex: 1; min-width: 240px; display: flex; flex-direction: column; gap: 4px;">
            <canvas id="socratic-waveform-canvas" width="450" height="32" style="width: 100%; height: 32px; background: rgba(0,0,0,0.2); border-radius: 4px; border: 1px solid var(--border);"></canvas>
            <div style="display: flex; justify-content: space-between; font-size: 10.5px; color: var(--muted); font-family: monospace;">
              <span id="socratic-time-current">0:00</span>
              <span id="socratic-time-duration">0:14</span>
            </div>
          </div>

          <div style="display: flex; align-items: center; gap: 6px;">
            <span style="font-size: 11px; color: var(--muted);">Speed:</span>
            <button class="filter-pill active" id="btn-speed-1x" onclick="setSocraticPlaybackRate(1.0)" style="padding: 2px 8px; font-size: 11px;">1.0x</button>
            <button class="filter-pill" id="btn-speed-125x" onclick="setSocraticPlaybackRate(1.25)" style="padding: 2px 8px; font-size: 11px;">1.25x</button>
          </div>
        </div>
      </div>

      <!-- Student Voice Oral Reflection Drill Canvas -->
      <div style="border-top: 1px solid var(--border); padding-top: 18px;">
        <h3 style="font-size: 14px; color: var(--astryx-text-contrast); margin-bottom: 10px; display: flex; align-items: center; gap: 8px;">
          <span>🗣️ Student Oral Response & Diagnostic Verification</span>
          <span class="badge badge-yellow">SocraticOralEvaluator</span>
        </h3>
        
        <p style="font-size: 12.5px; color: var(--muted); margin-bottom: 12px;">
          Record or transcribe the student's verbal explanation below. AIM analyzes conceptual mastery, identifies missing key vocabulary, and outputs real-time pedagogical praise or scaffolding adjustments.
        </p>

        <div style="display: flex; gap: 12px; margin-bottom: 12px; flex-wrap: wrap;">
          <button class="btn btn-outline btn-sm" id="btn-voice-record" onclick="toggleVoiceRecording()" style="width: auto; margin: 0;">
            🎙️ Simulate Voice Record
          </button>
          <button class="btn btn-sm" onclick="runOralEvaluation()" style="width: auto; margin: 0;">
            ⚡ Evaluate Conceptual Mastery
          </button>
        </div>

        <div style="margin-bottom: 14px;">
          <textarea id="oral-transcript-input" rows="2" style="width: 100%; background: var(--bg); border: 1px solid var(--border); color: var(--astryx-text-contrast); border-radius: 6px; padding: 10px; font-size: 13px; font-family: inherit; resize: vertical;" placeholder="Student transcript... (e.g. 'Zero guards the hundreds chair so the thousands do not crash into tens.')">Zero guards the hundreds chair so the thousands room does not crash into tens.</textarea>
        </div>

        <!-- Oral Evaluation Live Result Card -->
        <div id="oral-eval-result" style="display: none; background: rgba(15, 23, 42, 0.6); border: 1px solid var(--border); border-radius: 8px; padding: 16px;">
          <!-- Dynamically populated via vanilla JS -->
        </div>
      </div>
    </div>
  </div>`;
}
