/** WebGL 可用性探测（T4-7）：只看「能不能拿到上下文」，不创建渲染器、不污染主画面 */
export function hasWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const context =
      canvas.getContext('webgl2') ??
      canvas.getContext('webgl') ??
      canvas.getContext('experimental-webgl');
    if (!context) return false;
    // 主动释放：探测本身不该占用一个长期上下文（部分机器上限很低）
    const lose = (context as WebGLRenderingContext).getExtension('WEBGL_lose_context');
    lose?.loseContext();
    return true;
  } catch {
    return false;
  }
}
