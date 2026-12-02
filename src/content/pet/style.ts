// 桌宠样式。全部落在 shadow root 内，页面拿不到也不受页面样式影响（E02）。
export const PET_CSS = `
  .zhpet-stage {
    position: relative;
    width: 128px;
    pointer-events: none;
  }
  .zhpet-pet {
    position: relative;
    width: 128px;
    height: 128px;
    pointer-events: auto;
    cursor: grab;
    touch-action: none;
  }
  .zhpet-pet:active { cursor: grabbing; }
  .zhpet-pet-frame {
    position: absolute;
    inset: 0;
    width: 128px;
    height: 128px;
    object-fit: contain;
    opacity: 0;
    transition: opacity 120ms linear;
    user-select: none;
    -webkit-user-drag: none;
  }
  .zhpet-pet-frame.is-active { opacity: 1; }
  .zhpet-bubble {
    position: absolute;
    right: 0;
    bottom: calc(100% + 6px);
    /* 窄屏与 125% 缩放时不能顶出视口：min() 让气泡跟着可用宽度收，而不是溢出（5-4）。
       width:max-content 是必须的：绝对定位元素默认按包含块（桌宠舞台 104/128px）收缩，
       不加就会被挤成一条竖着的窄条（125% 缩放下实测 104px 宽、88px 高）。 */
    width: max-content;
    max-width: min(220px, calc(100vw - 64px));
    padding: 8px 10px;
    border-radius: 12px;
    background: #ffffff;
    color: #1f2329;
    font-size: 13px;
    line-height: 1.5;
    box-shadow: 0 4px 16px rgba(15, 23, 42, 0.16);
    white-space: normal;
    word-break: break-word;
    pointer-events: none;
  }
  .zhpet-bubble[data-tone='warm'] { background: #fff4e6; }
  .zhpet-bubble[data-tone='tired'] { background: #eef2ff; }
  .zhpet-bubble[hidden] { display: none; }
  .zhpet-notice {
    position: fixed;
    right: 24px;
    /* 与提示卡同一水平线：都落在气泡之上，避免压住桌宠 */
    bottom: 300px;
    width: 300px;
    padding: 14px 16px;
    border-radius: 14px;
    background: #ffffff;
    color: #1f2329;
    font-size: 13px;
    line-height: 1.6;
    box-shadow: 0 12px 36px rgba(15, 23, 42, 0.24);
    pointer-events: auto;
  }
  .zhpet-notice h2 {
    margin: 0 0 8px;
    font-size: 14px;
    font-weight: 600;
  }
  .zhpet-notice dl { margin: 0 0 10px; }
  .zhpet-notice dt { font-weight: 600; margin-top: 6px; }
  .zhpet-notice dd { margin: 0; color: #4b5563; }
  .zhpet-notice-actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
  .zhpet-notice button {
    padding: 5px 12px;
    border-radius: 8px;
    border: 1px solid #d0d5dd;
    background: #ffffff;
    color: #1f2329;
    font-size: 12px;
    cursor: pointer;
  }
  .zhpet-notice button[data-primary] {
    border-color: #1f6feb;
    background: #1f6feb;
    color: #ffffff;
  }
  /* 窄屏（1366×768 / 125% 缩放）：桌宠缩一档，给右侧正文与「回到顶部」留出空隙 */
  @media (max-width: 1440px) {
    .zhpet-stage {
      width: 104px;
    }
    .zhpet-pet,
    .zhpet-pet-frame {
      width: 104px;
      height: 104px;
    }
    .zhpet-bubble {
      max-width: min(200px, calc(100vw - 56px));
      font-size: 12px;
    }
    .zhpet-notice {
      right: 16px;
      bottom: 272px;
      width: min(300px, calc(100vw - 32px));
    }
  }
`;
