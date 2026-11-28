/**
 * YouTube コメント横並び（おすすめ入れ替え）コンテンツスクリプト
 *
 * 右側の関連動画（#related）と動画下のコメント欄（#comments）をDOM上で入れ替え、
 * 右側コメント欄を独立スクロール化・動画下の関連動画をグリッド表示にします。
 */

(() => {
  'use strict';

  const DEFAULT_SETTINGS = {
    enabled: true,
    replyCollapseEnabled: true,
    sidebarWidth: 420,
    relatedColumns: 'auto',
  };

  const ACTIVE_CLASS = 'yt-swap-active';
  const COMMENTS_ANCHOR_ATTR = 'data-yt-swap-anchor';
  const REPLIES_COLLAPSED_CLASS = 'yt-swap-replies-collapsed';
  const REPLY_BAR_TOP_CLASS = 'yt-swap-reply-bar--top';
  const REPLY_BAR_BOTTOM_CLASS = 'yt-swap-reply-bar--bottom';

  let currentSettings = { ...DEFAULT_SETTINGS };
  let isSwapped = false;
  let scheduledFrame = null;
  let scheduledReplyFrame = null;
  let lastScrollDispatchAt = 0;
  let commentScrollBoundEl = null;
  let domObserver = null;
  let flexyAttrObserver = null;
  let observedFlexyEl = null;
  let commentsReplyObserver = null;
  let observedCommentsEl = null;

  /**
   * 現在のページが動画視聴ページ（/watch）か判定する
   */
  function isWatchPage() {
    return window.location.pathname === '/watch';
  }

  /**
   * ytd-watch-flexy 要素を取得する
   */
  function getWatchFlexy() {
    return document.querySelector('ytd-watch-flexy');
  }

  /**
   * 入れ替えを適用すべき状態かどうかを判定する
   * 1カラム表示時やフルスクリーン時はレイアウト崩れを防ぐため元に戻す
   */
  function shouldApplySwap(flexy) {
    if (!currentSettings.enabled || !isWatchPage() || !flexy) {
      return false;
    }
    const isTwoColumns = flexy.hasAttribute('is-two-columns_');
    const isFullscreen = flexy.hasAttribute('fullscreen');
    return isTwoColumns && !isFullscreen;
  }

  /**
   * 元のDOM位置を記憶するための非表示アンカー要素を取得または作成する
   */
  function ensureAnchor(name, targetEl) {
    let anchor = document.querySelector(`[${COMMENTS_ANCHOR_ATTR}="${name}"]`);
    if (!anchor && targetEl && targetEl.parentNode) {
      anchor = document.createElement('div');
      anchor.setAttribute(COMMENTS_ANCHOR_ATTR, name);
      anchor.style.display = 'none';
      targetEl.parentNode.insertBefore(anchor, targetEl);
    }
    return anchor;
  }

  /**
   * CSSカスタムプロパティ（幅・関連動画の列数）をルートに反映する
   */
  function applyCssVariables() {
    const root = document.documentElement;
    root.style.setProperty(
      '--yt-swap-sidebar-width',
      `${currentSettings.sidebarWidth}px`
    );

    if (currentSettings.relatedColumns === 'auto') {
      root.style.setProperty(
        '--yt-swap-related-grid',
        'repeat(auto-fill, minmax(340px, 1fr))'
      );
    } else {
      const cols = Number(currentSettings.relatedColumns) || 2;
      root.style.setProperty(
        '--yt-swap-related-grid',
        `repeat(${cols}, minmax(0, 1fr))`
      );
    }
  }

  /**
   * YouTube側の遅延読み込み（IntersectionObserver / iron-scroll-threshold）を補助するため、
   * 必要に応じて window の scroll イベントをスロットル付きで発火させる
   */
  function nudgeYoutubeLazyLoad(force = false) {
    const now = Date.now();
    if (!force && now - lastScrollDispatchAt < 250) {
      return;
    }
    lastScrollDispatchAt = now;
    window.dispatchEvent(new Event('scroll'));
  }

  /**
   * 右側の独立スクロール内で下端付近に達したら追加コメント読み込みを促す
   */
  function handleCommentsScroll(event) {
    const el = event.currentTarget;
    if (!el) return;
    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (remaining < 480) {
      nudgeYoutubeLazyLoad();
    }
  }

  /**
   * コメント欄内のクリック（純正の「返信を非表示」「○件の返信」再クリック等）で
   * hidden属性やクラスだけ切り替わるケースでもボタン表示を再同期する
   */
  function handleCommentsClick(event) {
    if (!currentSettings.replyCollapseEnabled) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || !target.closest('ytd-comment-replies-renderer')) return;
    scheduleReplySync();
    setTimeout(scheduleReplySync, 150);
  }

  /**
   * コメント欄内の返信コンテナの属性変化（hidden切替など）とクリックを監視する
   * ※ 2回目以降の展開ではDOMノードが追加されず属性のみ変わるため、childList監視だけでは検知できない
   */
  function bindCommentsReplyWatch(commentsEl) {
    if (observedCommentsEl === commentsEl) return;
    unbindCommentsReplyWatch();
    if (!commentsEl) return;

    observedCommentsEl = commentsEl;
    commentsEl.addEventListener('click', handleCommentsClick, true);
    commentsReplyObserver = new MutationObserver((mutations) => {
      if (!currentSettings.replyCollapseEnabled) return;
      for (const m of mutations) {
        if (
          m.target instanceof Element &&
          (m.target.matches(
            '#expanded-threads, #collapsed-threads, #expander, #expander-contents, ytd-comment-replies-renderer'
          ) ||
            m.target.closest('ytd-comment-replies-renderer'))
        ) {
          scheduleReplySync();
          break;
        }
      }
    });
    commentsReplyObserver.observe(commentsEl, {
      attributes: true,
      attributeFilter: ['hidden'],
      subtree: true,
    });
  }

  /**
   * コメント欄の返信監視を解除する
   */
  function unbindCommentsReplyWatch() {
    if (commentsReplyObserver) {
      commentsReplyObserver.disconnect();
      commentsReplyObserver = null;
    }
    if (observedCommentsEl) {
      observedCommentsEl.removeEventListener('click', handleCommentsClick, true);
      observedCommentsEl = null;
    }
  }

  /**
   * コメント欄に独立スクロール用のリスナーを紐づける
   */
  function bindCommentsScroll(commentsEl) {
    if (commentScrollBoundEl === commentsEl) return;
    unbindCommentsScroll();
    if (commentsEl) {
      commentsEl.addEventListener('scroll', handleCommentsScroll, {
        passive: true,
      });
      commentScrollBoundEl = commentsEl;
    }
  }

  /**
   * コメント欄のスクロールリスナーを解除する
   */
  function unbindCommentsScroll() {
    if (commentScrollBoundEl) {
      commentScrollBoundEl.removeEventListener('scroll', handleCommentsScroll);
      commentScrollBoundEl = null;
    }
  }

  /**
   * コメント欄と関連動画を入れ替える
   */
  function applySwap(flexy) {
    const commentsEl = flexy.querySelector('ytd-comments#comments');
    const relatedEl = flexy.querySelector('#related');
    const secondaryInner = flexy.querySelector('#secondary-inner');
    const belowEl = flexy.querySelector('#below');

    if (!commentsEl || !relatedEl || !secondaryInner || !belowEl) {
      return;
    }

    // 初回のみ元位置にアンカーを配置する（復元時に正確な位置へ戻すため）
    const commentsAnchor = ensureAnchor('comments', commentsEl);
    const relatedAnchor = ensureAnchor('related', relatedEl);

    if (!commentsAnchor || !relatedAnchor) {
      return;
    }

    // コメント欄を右カラム（#related の元位置）へ移動
    if (commentsEl.parentNode !== relatedAnchor.parentNode) {
      relatedAnchor.parentNode.insertBefore(commentsEl, relatedAnchor.nextSibling);
    }

    // 関連動画を左カラム下（#comments の元位置）へ移動
    if (relatedEl.parentNode !== commentsAnchor.parentNode) {
      commentsAnchor.parentNode.insertBefore(relatedEl, commentsAnchor.nextSibling);
    }

    applyCssVariables();
    document.documentElement.classList.add(ACTIVE_CLASS);
    bindCommentsScroll(commentsEl);
    isSwapped = true;

    // 移動直後にコメントの初回ロードが発火しないケースを防止
    requestAnimationFrame(() => {
      nudgeYoutubeLazyLoad(true);
    });
  }

  /**
   * 入れ替えを解除して元のDOM配置に戻す
   */
  function restoreLayout() {
    document.documentElement.classList.remove(ACTIVE_CLASS);
    unbindCommentsScroll();

    const commentsAnchor = document.querySelector(
      `[${COMMENTS_ANCHOR_ATTR}="comments"]`
    );
    const relatedAnchor = document.querySelector(
      `[${COMMENTS_ANCHOR_ATTR}="related"]`
    );
    const commentsEl = document.querySelector('ytd-watch-flexy ytd-comments#comments');
    const relatedEl = document.querySelector('ytd-watch-flexy #related');

    if (
      commentsEl &&
      commentsAnchor &&
      commentsAnchor.parentNode &&
      commentsEl.parentNode !== commentsAnchor.parentNode
    ) {
      commentsAnchor.parentNode.insertBefore(commentsEl, commentsAnchor.nextSibling);
    }

    if (
      relatedEl &&
      relatedAnchor &&
      relatedAnchor.parentNode &&
      relatedEl.parentNode !== relatedAnchor.parentNode
    ) {
      relatedAnchor.parentNode.insertBefore(relatedEl, relatedAnchor.nextSibling);
    }

    isSwapped = false;
  }

  /**
   * 親コメントが画面（または右側コメント欄）の上端より上に隠れていたら、見える位置までスクロールを戻す
   */
  function scrollThreadIntoViewIfNeeded(repliesEl) {
    const commentsEl = document.querySelector('ytd-watch-flexy ytd-comments#comments');
    const threadEl = repliesEl.closest('ytd-comment-thread-renderer');
    if (!commentsEl || !threadEl) return;

    const threadRect = threadEl.getBoundingClientRect();

    if (isSwapped) {
      const containerRect = commentsEl.getBoundingClientRect();
      // 親コメントの上端が右側コメント欄の表示範囲より上にある場合のみ調整
      if (threadRect.top < containerRect.top + 8) {
        const offset = threadRect.top - containerRect.top - 12;
        commentsEl.scrollTop = Math.max(0, commentsEl.scrollTop + offset);
      }
    } else {
      const headerHeight = 68;
      if (threadRect.top < headerHeight) {
        window.scrollBy({
          top: threadRect.top - headerHeight - 8,
          behavior: 'instant',
        });
      }
    }
  }

  /**
   * 返信の開閉ボタン要素を作成する
   */
  function createReplyBar(positionClass, onClick) {
    const bar = document.createElement('div');
    bar.className = `yt-swap-reply-bar ${positionClass}`;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'yt-swap-reply-btn';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });

    bar.appendChild(btn);
    return bar;
  }

  /**
   * 展開前の純正「○ 件の返信」ラベルを記憶しておく
   */
  function captureOriginalRepliesLabel(repliesEl) {
    if (repliesEl.dataset.ytSwapOriginalLabel) return;
    const btn = repliesEl.querySelector(
      ':scope > #collapsed-threads .show-replies-button, :scope > #collapsed-threads button, #more-replies button'
    );
    const text = btn?.textContent?.trim();
    if (text) {
      repliesEl.dataset.ytSwapOriginalLabel = text;
    }
  }

  /**
   * 展開されている返信スレッドの開閉ボタン表示・ラベルを更新する
   */
  function updateReplyBarState(repliesEl, replyCount) {
    const isCollapsed = repliesEl.classList.contains(REPLIES_COLLAPSED_CLASS);
    const hasNativeCollapsed = Boolean(
      repliesEl.querySelector(':scope > #collapsed-threads')
    );
    const topBar = repliesEl.querySelector(`:scope > .${REPLY_BAR_TOP_CLASS}`);
    const topBtn = topBar?.querySelector('.yt-swap-reply-btn');
    const bottomBtn = repliesEl.querySelector(
      `:scope > .${REPLY_BAR_BOTTOM_CLASS} .yt-swap-reply-btn`
    );

    if (topBar && topBtn) {
      if (isCollapsed && hasNativeCollapsed) {
        topBar.style.display = 'none';
      } else {
        topBar.style.display = '';
        topBtn.classList.toggle('yt-swap-reply-btn--restore', isCollapsed);
        if (isCollapsed) {
          const originalLabel =
            repliesEl.dataset.ytSwapOriginalLabel || `${replyCount} 件の返信`;
          topBtn.textContent = `${originalLabel} ∨`;
        } else {
          topBtn.textContent = '▲ 返信を閉じる';
        }
      }
    }

    if (bottomBtn) {
      bottomBtn.textContent = '▲ 返信を閉じる';
    }
  }

  /**
   * 展開されている返信コンテナ要素（新UIの #expanded-threads 優先、旧UIの #expander-contents にも対応）を返す
   */
  function getActiveRepliesContainer(repliesEl) {
    const isSelfCollapsed = repliesEl.classList.contains(REPLIES_COLLAPSED_CLASS);

    const isVisibleByYoutube = (el) => {
      if (!el || el.hasAttribute('hidden')) return false;
      // 拡張機能自身で折りたたんでいる間はCSSでdisplay:noneにしているため、hidden属性のみで判定する
      if (isSelfCollapsed) return true;
      return window.getComputedStyle(el).display !== 'none';
    };

    const expandedThreads = repliesEl.querySelector(':scope > #expanded-threads');
    if (isVisibleByYoutube(expandedThreads)) {
      const count = expandedThreads.querySelectorAll(
        'ytd-comment-view-model, ytd-comment-renderer'
      ).length;
      if (count > 0) {
        return { container: expandedThreads, count };
      }
    }

    const legacyExpander = repliesEl.querySelector('#expander-contents');
    if (isVisibleByYoutube(legacyExpander)) {
      const count = legacyExpander.querySelectorAll(
        'ytd-comment-view-model, ytd-comment-renderer'
      ).length;
      if (count > 0) {
        return { container: legacyExpander, count };
      }
    }

    return null;
  }

  /**
   * 展開されているすべての返信スレッドに「返信を閉じる」ボタンを同期する
   */
  function syncReplyToggleButtons() {
    scheduledReplyFrame = null;

    if (!currentSettings.replyCollapseEnabled || !isWatchPage()) {
      unbindCommentsReplyWatch();
      cleanupReplyToggleButtons();
      return;
    }

    const commentsEl = document.querySelector('ytd-watch-flexy ytd-comments#comments');
    if (!commentsEl) return;

    bindCommentsReplyWatch(commentsEl);

    const replyRenderers = commentsEl.querySelectorAll('ytd-comment-replies-renderer');
    for (const repliesEl of replyRenderers) {
      // 返信の返信（サブスレッド）には閉じるボタンを出さない
      if (
        repliesEl.closest('ytd-comment-thread-renderer[is-sub-thread]') ||
        repliesEl.parentElement?.closest('ytd-comment-replies-renderer')
      ) {
        continue;
      }

      // 展開前の元ラベル（「○ 件の返信」）を記憶しておく
      captureOriginalRepliesLabel(repliesEl);

      const active = getActiveRepliesContainer(repliesEl);
      let topBar = repliesEl.querySelector(`:scope > .${REPLY_BAR_TOP_CLASS}`);
      let bottomBar = repliesEl.querySelector(`:scope > .${REPLY_BAR_BOTTOM_CLASS}`);

      if (!active || !active.container.parentNode) {
        repliesEl.classList.remove(REPLIES_COLLAPSED_CLASS);
        if (topBar) topBar.style.display = 'none';
        if (bottomBar) bottomBar.style.display = 'none';
        continue;
      }

      const { container, count } = active;

      const handleToggle = () => {
        const willCollapse = !repliesEl.classList.contains(REPLIES_COLLAPSED_CLASS);
        repliesEl.classList.toggle(REPLIES_COLLAPSED_CLASS, willCollapse);
        const latestCount = container.querySelectorAll(
          'ytd-comment-view-model, ytd-comment-renderer'
        ).length;
        updateReplyBarState(repliesEl, latestCount);
        if (willCollapse) {
          scrollThreadIntoViewIfNeeded(repliesEl);
        }
      };

      // 純正の #collapsed-threads が残っている場合、再クリックで折りたたみを解除する
      const nativeCollapsed = repliesEl.querySelector(':scope > #collapsed-threads');
      if (nativeCollapsed && !nativeCollapsed.dataset.ytSwapBound) {
        nativeCollapsed.dataset.ytSwapBound = '1';
        nativeCollapsed.addEventListener(
          'click',
          (e) => {
            if (repliesEl.classList.contains(REPLIES_COLLAPSED_CLASS)) {
              e.preventDefault();
              e.stopPropagation();
              handleToggle();
            }
          },
          true
        );
      }

      if (!topBar) {
        topBar = createReplyBar(REPLY_BAR_TOP_CLASS, handleToggle);
        container.parentNode.insertBefore(topBar, container);
      }
      if (!bottomBar) {
        bottomBar = createReplyBar(REPLY_BAR_BOTTOM_CLASS, handleToggle);
        container.parentNode.insertBefore(bottomBar, container.nextSibling);
      }

      bottomBar.style.display = '';
      updateReplyBarState(repliesEl, count);
    }
  }

  /**
   * 機能OFF時に返信の開閉ボタンと折りたたみ状態をすべて解除する
   */
  function cleanupReplyToggleButtons() {
    document.querySelectorAll(`.${REPLIES_COLLAPSED_CLASS}`).forEach((el) => {
      el.classList.remove(REPLIES_COLLAPSED_CLASS);
    });
    document.querySelectorAll('.yt-swap-reply-bar').forEach((el) => {
      el.remove();
    });
  }

  /**
   * 返信ボタン同期を1フレームにまとめて実行する
   */
  function scheduleReplySync() {
    if (scheduledReplyFrame !== null) return;
    scheduledReplyFrame = requestAnimationFrame(syncReplyToggleButtons);
  }

  /**
   * ytd-watch-flexy の属性変化（2カラム/1カラム、フルスクリーン、シアター）を監視する
   */
  function observeWatchFlexyAttributes(flexy) {
    if (observedFlexyEl === flexy) return;
    if (flexyAttrObserver) {
      flexyAttrObserver.disconnect();
    }
    observedFlexyEl = flexy;
    if (!flexy) return;

    flexyAttrObserver = new MutationObserver(() => {
      scheduleSync();
    });
    flexyAttrObserver.observe(flexy, {
      attributes: true,
      attributeFilter: ['is-two-columns_', 'fullscreen', 'theater'],
    });
  }

  /**
   * 現在のページ状態・設定に合わせてレイアウトを同期する
   */
  function syncLayout() {
    scheduledFrame = null;

    if (!isWatchPage()) {
      if (isSwapped || document.documentElement.classList.contains(ACTIVE_CLASS)) {
        restoreLayout();
      }
      unbindCommentsReplyWatch();
      cleanupReplyToggleButtons();
      return;
    }

    const flexy = getWatchFlexy();
    observeWatchFlexyAttributes(flexy);

    if (shouldApplySwap(flexy)) {
      applySwap(flexy);
    } else if (isSwapped || document.documentElement.classList.contains(ACTIVE_CLASS)) {
      restoreLayout();
    }

    // 返信折りたたみ機能はレイアウト入れ替え設定とは独立して同期する
    scheduleReplySync();
  }

  /**
   * 連続するDOM変更を1フレームにまとめて同期する
   */
  function scheduleSync() {
    if (scheduledFrame !== null) return;
    scheduledFrame = requestAnimationFrame(syncLayout);
  }

  /**
   * 設定を読み込んで初期化する
   */
  function loadSettingsAndInit() {
    const storageArea = chrome.storage?.sync || chrome.storage?.local;
    if (!storageArea) {
      scheduleSync();
      return;
    }

    storageArea.get(DEFAULT_SETTINGS, (items) => {
      currentSettings = { ...DEFAULT_SETTINGS, ...items };
      applyCssVariables();
      scheduleSync();
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'sync' && areaName !== 'local') return;
      let changed = false;
      for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (changes[key]) {
          currentSettings[key] = changes[key].newValue;
          changed = true;
        }
      }
      if (changed) {
        applyCssVariables();
        scheduleSync();
      }
    });
  }

  /**
   * YouTubeのSPA遷移と要素出現を監視する
   */
  function setupObservers() {
    window.addEventListener('yt-navigate-finish', () => {
      scheduleSync();
      // SPA遷移直後はDOM構築が遅延することがあるため数回追いかけ同期する
      setTimeout(scheduleSync, 400);
      setTimeout(scheduleSync, 1200);
    });

    window.addEventListener('yt-page-data-updated', scheduleSync);
    window.addEventListener('resize', scheduleSync, { passive: true });

    domObserver = new MutationObserver((mutations) => {
      if (!isWatchPage()) return;
      const flexy = getWatchFlexy();
      if (!flexy) return;

      // 必要な要素がまだ入れ替えられていない場合のみレイアウト同期をスケジュール
      if (shouldApplySwap(flexy)) {
        const commentsEl = flexy.querySelector('ytd-comments#comments');
        const secondaryInner = flexy.querySelector('#secondary-inner');
        if (
          commentsEl &&
          secondaryInner &&
          !secondaryInner.contains(commentsEl)
        ) {
          scheduleSync();
        }
      }

      // 返信展開のDOM変化を検知したら「返信を閉じる」ボタンを同期
      if (currentSettings.replyCollapseEnabled) {
        for (const m of mutations) {
          if (
            m.target instanceof Element &&
            (m.target.closest('ytd-comment-replies-renderer') ||
              m.target.matches('ytd-comment-replies-renderer') ||
              m.target.closest('ytd-comments#comments'))
          ) {
            scheduleReplySync();
            break;
          }
        }
      }
    });

    domObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  loadSettingsAndInit();
  setupObservers();
})();
