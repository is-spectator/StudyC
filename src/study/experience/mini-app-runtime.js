// Fixed trusted runtime. Imported as a content-hashed static asset, never model code.
/** Only this fixed renderer executes. Model strings always become text nodes. */
function renderMiniApp() {
    const data = document.getElementById('mini-app-data');
    const raw = data instanceof HTMLTemplateElement ? data.content.textContent : null;
    if (!raw)
        return;
    const doc = JSON.parse(raw);
    const root = document.getElementById('app');
    document.documentElement.dataset.theme = doc.theme;
    document.documentElement.dataset.font = doc.font;
    function element(tag, text, className) {
        const node = document.createElement(tag);
        if (text !== undefined)
            node.textContent = text;
        if (className)
            node.className = className;
        return node;
    }
    root.append(element('div', 'STUDYC · MINI APP', 'eyebrow'), element('h1', doc.title));
    for (const block of doc.blocks) {
        const section = element('section', undefined, 'block');
        if (block.heading)
            section.append(element('h2', block.heading));
        if (block.type === 'text')
            section.append(element('p', block.text, 'copy'));
        if (block.type === 'mcq') {
            section.append(element('p', block.prompt, 'prompt'));
            const choices = element('div', undefined, 'choices');
            const feedback = element('p', undefined, 'feedback');
            feedback.setAttribute('role', 'status');
            block.options.forEach((option, index) => {
                const button = element('button', String.fromCharCode(65 + index) + '. ' + option);
                button.type = 'button';
                button.onclick = () => {
                    choices.querySelectorAll('button').forEach(item => { item.disabled = true; });
                    button.classList.add(index === block.answerIndex ? 'correct' : 'incorrect');
                    feedback.textContent = (index === block.answerIndex ? '回答正确。' : '正确答案：' + block.options[block.answerIndex] + '。') + ' ' + block.explanation;
                    feedback.classList.add('visible');
                    const again = element('button', '再试一次', 'secondary');
                    again.onclick = () => {
                        choices.querySelectorAll('button').forEach(item => { item.disabled = false; item.classList.remove('correct', 'incorrect'); });
                        feedback.textContent = '';
                        feedback.classList.remove('visible');
                        again.remove();
                    };
                    section.append(again);
                };
                choices.append(button);
            });
            section.append(choices, feedback);
        }
        if (block.type === 'flipcard') {
            const button = element('button', undefined, 'flipcard');
            let back = false;
            const content = element('span', block.front), hint = element('small', '点击查看背面');
            button.append(content, hint);
            button.setAttribute('aria-label', '翻转闪卡');
            button.onclick = () => { back = !back; content.textContent = back ? block.back : block.front; hint.textContent = back ? '点击返回正面' : '点击查看背面'; button.setAttribute('aria-pressed', String(back)); };
            section.append(button);
        }
        if (block.type === 'checklist') {
            for (const item of block.items) {
                const label = element('label', undefined, 'checkitem'), input = document.createElement('input');
                input.type = 'checkbox';
                label.append(input, element('span', item));
                section.append(label);
            }
        }
        if (block.type === 'timer') {
            let remaining = block.minutes * 60_000, endAt = null;
            const display = element('strong', undefined, 'timer'), controls = element('div', undefined, 'timer-controls');
            const start = element('button', '开始'), reset = element('button', '重置', 'secondary');
            const tick = () => {
                const left = endAt === null ? remaining : Math.max(0, endAt - Date.now());
                const seconds = Math.ceil(left / 1000);
                display.textContent = Math.floor(seconds / 60).toString().padStart(2, '0') + ':' + (seconds % 60).toString().padStart(2, '0');
                if (endAt !== null && left === 0) {
                    endAt = null;
                    remaining = 0;
                    start.textContent = '已完成';
                    start.disabled = true;
                }
            };
            start.onclick = () => { if (endAt === null) {
                endAt = Date.now() + remaining;
                start.textContent = '暂停';
            }
            else {
                remaining = Math.max(0, endAt - Date.now());
                endAt = null;
                start.textContent = '继续';
            } tick(); };
            reset.onclick = () => { remaining = block.minutes * 60_000; endAt = null; start.disabled = false; start.textContent = '开始'; tick(); };
            tick();
            const interval = window.setInterval(tick, 250);
            window.addEventListener('pagehide', () => window.clearInterval(interval), { once: true });
            controls.append(start, reset);
            section.append(display, controls);
        }
        if (block.citations) {
            const detail = element('details', undefined, 'citations');
            detail.append(element('summary', '查看资料依据'));
            for (const cite of block.citations)
                detail.append(element('blockquote', cite.quote), element('small', cite.sourceId + ' · v' + cite.version + (cite.page ? ' · 第 ' + cite.page + ' 页' : '')));
            section.append(detail);
        }
        root.append(section);
    }
    root.append(element('p', '这里的作答、勾选和计时仅属于本次运行；重新打开版本会重置。', 'footnote'));
}
renderMiniApp();
