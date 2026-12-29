// 하단 '문의하기': 메일 주소를 드러내지 않고 minaryhub-star 서버(Brevo)로 문의를 보낸다.
// 첫 페이지와 앱 소개 페이지가 함께 쓴다. [data-contact] 버튼을 누르면 창이 열린다.
(() => {
  const API = 'https://minaryhub-star.vercel.app/api/contact';
  const L = {
    en: {
      open: 'Contact', title: 'Contact us', name: 'Name (optional)', email: 'Your email', emailHint: 'Only used to reply to you.',
      app: 'About', general: 'General', message: 'Message', send: 'Send', sending: 'Sending…', cancel: 'Close',
      ok: 'Thanks! Your message was sent. We’ll reply by email.', invalid: 'Please check your email address and message.',
      badEmail: 'Please enter a valid email address so we can reply.', noMessage: 'Please write a message.',
      rate: 'Too many messages. Please try again in a few minutes.', fail: 'Couldn’t send your message. Please try again later.',
    },
    ko: {
      open: '문의하기', title: '문의하기', name: '이름 (선택)', email: '답장 받을 메일', emailHint: '답장할 때만 사용합니다.',
      app: '관련 앱', general: '일반 문의', message: '내용', send: '보내기', sending: '보내는 중…', cancel: '닫기',
      ok: '보냈습니다. 메일로 답장드릴게요.', invalid: '메일 주소와 내용을 확인해 주세요.',
      badEmail: '답장 받을 메일 주소를 올바르게 입력해 주세요.', noMessage: '내용을 입력해 주세요.',
      rate: '잠시 후 다시 보내 주세요.', fail: '보내지 못했습니다. 잠시 후 다시 시도해 주세요.',
    },
    zh: {
      open: '联系我们', title: '联系我们', name: '姓名（可选）', email: '您的邮箱', emailHint: '仅用于回复您。',
      app: '相关应用', general: '一般咨询', message: '留言内容', send: '发送', sending: '发送中…', cancel: '关闭',
      ok: '已发送！我们会通过邮件回复您。', invalid: '请检查您的邮箱地址和留言内容。',
      badEmail: '请输入有效的邮箱地址以便我们回复。', noMessage: '请输入留言内容。',
      rate: '发送过于频繁，请几分钟后再试。', fail: '发送失败，请稍后重试。',
    },
    ru: {
      open: 'Связаться', title: 'Связаться с нами', name: 'Имя (необязательно)', email: 'Ваш email', emailHint: 'Используется только для ответа.',
      app: 'Приложение', general: 'Общий вопрос', message: 'Сообщение', send: 'Отправить', sending: 'Отправка…', cancel: 'Закрыть',
      ok: 'Спасибо! Сообщение отправлено. Мы ответим по почте.', invalid: 'Проверьте email и текст сообщения.',
      badEmail: 'Введите корректный email для ответа.', noMessage: 'Напишите сообщение.',
      rate: 'Слишком много сообщений. Повторите через пару минут.', fail: 'Не удалось отправить. Попробуйте позже.',
    },
    es: {
      open: 'Contacto', title: 'Contáctanos', name: 'Nombre (opcional)', email: 'Tu correo', emailHint: 'Solo se usa para responderte.',
      app: 'Sobre', general: 'General', message: 'Mensaje', send: 'Enviar', sending: 'Enviando…', cancel: 'Cerrar',
      ok: '¡Gracias! Tu mensaje fue enviado. Responderemos por correo.', invalid: 'Revisa tu correo electrónico y el mensaje.',
      badEmail: 'Introduce un correo electrónico válido para responderte.', noMessage: 'Por favor, escribe un mensaje.',
      rate: 'Demasiados mensajes. Inténtalo de nuevo en unos minutos.', fail: 'No se pudo enviar tu mensaje. Inténtalo más tarde.',
    },
    pt: {
      open: 'Contato', title: 'Fale conosco', name: 'Nome (opcional)', email: 'Seu e-mail', emailHint: 'Usado apenas para responder você.',
      app: 'Sobre', general: 'Geral', message: 'Mensagem', send: 'Enviar', sending: 'Enviando…', cancel: 'Fechar',
      ok: 'Obrigado! Sua mensagem foi enviada. Responderemos por e-mail.', invalid: 'Verifique seu endereço de e-mail e a mensagem.',
      badEmail: 'Digite um endereço de e-mail válido para respondermos.', noMessage: 'Por favor, escreva uma mensagem.',
      rate: 'Muitas mensagens. Tente novamente em alguns minutos.', fail: 'Não foi possível enviar sua mensagem. Tente novamente mais tarde.',
    },
  };
  const lang = () => {
    const raw = (document.documentElement.lang || '').toLowerCase();
    for (const k of ['ko', 'zh', 'ru', 'es', 'pt']) {
      if (raw === k || raw.startsWith(k + '-')) return k;
    }
    return 'en';
  };
  const t = (k) => (L[lang()] || L.en)[k];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const label = () => document.querySelectorAll('[data-contact]').forEach((b) => {
    if (!b.hasAttribute('data-contact-custom')) b.textContent = t('open');
  });
  label();
  document.addEventListener('mh:lang', label);

  let dlg, openedAt = 0, apps = null;
  async function appList() {
    if (apps) return apps;
    try {
      const d = await fetch('data/repos.json', { cache: 'no-cache' }).then((r) => r.json());
      const l = lang();
      apps = (d.repos || []).map((r) => ({
        name: r.name,
        label: (l === 'ko' ? (r.displayNameKo || r.displayNameEn) : (r.displayNameEn || r.displayName)) || r.name,
      }));
    } catch { apps = []; }
    return apps;
  }

  async function open(preset) {
    if (dlg?.open) return;
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.className = 'contact';
      dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
      document.body.appendChild(dlg);
    }
    apps = null;
    const list = await appList();
    if (dlg.open) return;
    dlg.innerHTML = `<form method="dialog" novalidate>
      <h2>${t('title')}</h2>
      <label>${t('name')}<input name="name" maxlength="100" autocomplete="name"></label>
      <label>${t('email')}<input name="email" type="email" maxlength="200" required autocomplete="email"><small>${t('emailHint')}</small></label>
      <label>${t('app')}<select name="app"><option value="">${t('general')}</option>${list.map((a) =>
        `<option value="${esc(a.name)}"${a.name === preset ? ' selected' : ''}>${esc(a.label)}</option>`).join('')}</select></label>
      <label>${t('message')}<textarea name="message" rows="6" maxlength="5000" required></textarea></label>
      <label class="hp" aria-hidden="true">Website<input name="website" tabindex="-1" autocomplete="off"></label>
      <p class="status" role="status"></p>
      <div class="row"><button type="button" class="btn ghost" value="cancel">${t('cancel')}</button><button class="btn primary" type="submit">${t('send')}</button></div>
    </form>`;
    const f = dlg.querySelector('form'), st = dlg.querySelector('.status'), sendBtn = f.querySelector('[type=submit]');
    f.querySelector('.ghost').onclick = () => dlg.close();
    f.oninput = () => { if (st.classList.contains('err')) { st.textContent = ''; st.className = 'status'; } };
    f.onsubmit = async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(f));
      const bad = !/^\S+@\S+\.\S{2,}$/.test(v.email.trim()) ? 'badEmail' : !v.message.trim() ? 'noMessage' : '';
      if (bad) { st.textContent = t(bad); st.className = 'status err'; f.querySelector(bad === 'badEmail' ? '[name=email]' : '[name=message]').focus(); return; }
      sendBtn.disabled = true; sendBtn.textContent = t('sending'); st.textContent = ''; st.className = 'status';
      try {
        const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...v, lang: lang(), page: location.href.split('#')[0], openedMs: Date.now() - openedAt }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'fail');
        f.onsubmit = null;
        f.innerHTML = `<h2>${t('title')}</h2><p class="status ok" role="status">${t('ok')}</p><div class="row"><button type="button" class="btn primary" data-close>${t('cancel')}</button></div>`;
        const closeBtn = f.querySelector('[data-close]');
        closeBtn.onclick = () => dlg.close();
        closeBtn.focus();
      } catch (err) {
        st.textContent = t(['invalid', 'rate'].includes(err.message) ? err.message : 'fail'); st.className = 'status err';
        sendBtn.disabled = false; sendBtn.textContent = t('send');
      }
    };
    openedAt = Date.now();
    if (!dlg.open) dlg.showModal();
    f.querySelector('[name=email]').focus();
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-contact]'); if (!b) return;
    e.preventDefault(); open(b.dataset.app || '');
  });
})();
