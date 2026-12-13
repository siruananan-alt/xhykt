(() => {
  'use strict';
  async function list(auth) {
    const response = await fetch('https://micheal-enviorment1-d0bh1b0787c0.service.tcloudbase.com/etrain', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      cache: 'no-store',
      body: JSON.stringify(auth.token ? {action:'winterAdminList', token:auth.token} :
        {action:'winterVideoList', password:auth.password, pass:auth.pass}),
      signal: AbortSignal.timeout(12000),
    });
    const result = await response.json();
    if (result?.code === 'CLOSED' || result?.code === 'DENIED') {
      throw Object.assign(new Error(result.error), {accessError:true});
    }
    if (!response.ok || !Array.isArray(result?.videos) || !Array.isArray(result.lessons) ||
        (!auth.token && !result.pass)) throw new Error('暂时无法读取视频列表');
    return result;
  }
  window.WinterCatalog = {list};
})();
