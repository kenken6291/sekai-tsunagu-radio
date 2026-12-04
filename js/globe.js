/**
 * globe.js — 背景演出
 *  1) Google Earth Studio で書き出した動画（Drive / GitHub Pages）を再生
 *  2) 読み込めない場合は Drive プレビュー(iframe)
 *  3) それも無い場合は Canvas の3D風地球儀（国と国を光の弧で結ぶ）
 */
(function () {
  const C = window.APP_CONFIG;

  const Globe = {
    canvas: null, ctx: null, raf: 0, rot: 0, points: [], arcs: [], t: 0, targetRot: null,
    init(canvas) {
      this.canvas = canvas; this.ctx = canvas.getContext('2d');
      const resize = () => { const d = window.devicePixelRatio || 1; canvas.width = canvas.clientWidth * d; canvas.height = canvas.clientHeight * d; };
      resize(); window.addEventListener('resize', resize);
      // 背景の星
      this.stars = Array.from({ length: 160 }, () => ({ x: Math.random(), y: Math.random(), r: Math.random() * 1.2 + 0.2, a: Math.random() }));
      this.loop();
    },
    setCountries(codes) {
      const uniq = [...new Set(codes.filter(c => C.COUNTRIES[c]))];
      this.points = uniq.map(c => Object.assign({ code: c }, C.COUNTRIES[c]));
      this.arcs = [];
      for (let i = 0; i < this.points.length; i++) for (let j = i + 1; j < this.points.length; j++) this.arcs.push([this.points[i], this.points[j]]);
      if (this.points.length) {
        const avgLng = this.points.reduce((s, p) => s + p.lng, 0) / this.points.length;
        this.targetRot = -avgLng * Math.PI / 180;
      }
    },
    project(lat, lng, R, cx, cy, tilt) {
      const φ = lat * Math.PI / 180, λ = lng * Math.PI / 180 + this.rot;
      let x = Math.cos(φ) * Math.sin(λ), y = Math.sin(φ), z = Math.cos(φ) * Math.cos(λ);
      const y2 = y * Math.cos(tilt) - z * Math.sin(tilt), z2 = y * Math.sin(tilt) + z * Math.cos(tilt);
      return { x: cx + R * x, y: cy - R * y2, z: z2 };
    },
    slerp(a, b, t) {
      const toV = p => { const φ = p.lat * Math.PI / 180, λ = p.lng * Math.PI / 180; return [Math.cos(φ) * Math.cos(λ), Math.cos(φ) * Math.sin(λ), Math.sin(φ)]; };
      const va = toV(a), vb = toV(b);
      const d = Math.acos(Math.max(-1, Math.min(1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]))) || 1e-6;
      const s1 = Math.sin((1 - t) * d) / Math.sin(d), s2 = Math.sin(t * d) / Math.sin(d);
      const v = [va[0] * s1 + vb[0] * s2, va[1] * s1 + vb[1] * s2, va[2] * s1 + vb[2] * s2];
      return { lat: Math.asin(v[2]) * 180 / Math.PI, lng: Math.atan2(v[1], v[0]) * 180 / Math.PI, h: Math.sin(Math.PI * t) };
    },
    loop() {
      const c = this.ctx, W = this.canvas.width, H = this.canvas.height;
      this.t += 0.016;
      if (this.targetRot != null) {
        let diff = this.targetRot - this.rot;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        this.rot += Math.abs(diff) > 0.002 ? diff * 0.02 : 0;
        if (Math.abs(diff) <= 0.002) this.targetRot = null;
      } else this.rot += 0.0015;

      c.clearRect(0, 0, W, H);
      const bg = c.createRadialGradient(W / 2, H * 0.55, 0, W / 2, H * 0.55, Math.max(W, H) * 0.8);
      bg.addColorStop(0, '#0b1a3a'); bg.addColorStop(1, '#020617');
      c.fillStyle = bg; c.fillRect(0, 0, W, H);
      this.stars.forEach(s => { c.globalAlpha = 0.3 + 0.7 * Math.abs(Math.sin(this.t + s.a * 6)); c.fillStyle = '#fff'; c.beginPath(); c.arc(s.x * W, s.y * H, s.r, 0, 7); c.fill(); });
      c.globalAlpha = 1;

      const R = Math.min(W, H) * 0.36, cx = W / 2, cy = H * 0.52, tilt = 0.35;
      // 大気の光
      const glow = c.createRadialGradient(cx, cy, R * 0.9, cx, cy, R * 1.25);
      glow.addColorStop(0, 'rgba(56,189,248,0.35)'); glow.addColorStop(1, 'rgba(56,189,248,0)');
      c.fillStyle = glow; c.beginPath(); c.arc(cx, cy, R * 1.25, 0, 7); c.fill();
      // 海
      const sea = c.createRadialGradient(cx - R * 0.35, cy - R * 0.35, R * 0.1, cx, cy, R);
      sea.addColorStop(0, '#1e40af'); sea.addColorStop(1, '#0c1e4a');
      c.fillStyle = sea; c.beginPath(); c.arc(cx, cy, R, 0, 7); c.fill();
      // 経緯線
      c.strokeStyle = 'rgba(148,197,255,0.18)'; c.lineWidth = 1;
      for (let lat = -60; lat <= 60; lat += 30) this._path(lat, null, R, cx, cy, tilt);
      for (let lng = -180; lng < 180; lng += 30) this._path(null, lng, R, cx, cy, tilt);
      // 弧
      this.arcs.forEach(([a, b], idx) => {
        c.strokeStyle = 'rgba(250,204,21,0.85)'; c.lineWidth = 2 * (window.devicePixelRatio || 1);
        c.beginPath(); let started = false;
        for (let i = 0; i <= 60; i++) {
          const p = this.slerp(a, b, i / 60);
          const pr = this.project(p.lat, p.lng, R * (1 + 0.18 * p.h), cx, cy, tilt);
          if (pr.z < -0.05) { started = false; continue; }
          if (!started) { c.moveTo(pr.x, pr.y); started = true; } else c.lineTo(pr.x, pr.y);
        }
        c.stroke();
        // 弧上を流れる光
        const tt = ((this.t * 0.25 + idx * 0.3) % 1);
        const p = this.slerp(a, b, tt);
        const pr = this.project(p.lat, p.lng, R * (1 + 0.18 * p.h), cx, cy, tilt);
        if (pr.z > 0) { c.fillStyle = '#fff7c2'; c.beginPath(); c.arc(pr.x, pr.y, 4 * (window.devicePixelRatio || 1), 0, 7); c.fill(); }
      });
      // 国の点
      this.points.forEach(p => {
        const pr = this.project(p.lat, p.lng, R, cx, cy, tilt);
        if (pr.z < 0) return;
        const pulse = 6 + 4 * Math.sin(this.t * 3);
        const d = window.devicePixelRatio || 1;
        c.fillStyle = 'rgba(244,114,182,0.35)'; c.beginPath(); c.arc(pr.x, pr.y, pulse * d, 0, 7); c.fill();
        c.fillStyle = '#f472b6'; c.beginPath(); c.arc(pr.x, pr.y, 3.5 * d, 0, 7); c.fill();
        c.font = `${14 * d}px sans-serif`; c.fillStyle = '#fff';
        c.fillText(p.flag + ' ' + p.name, pr.x + 8 * d, pr.y - 8 * d);
      });
      this.raf = requestAnimationFrame(() => this.loop());
    },
    _path(lat, lng, R, cx, cy, tilt) {
      const c = this.ctx; c.beginPath(); let started = false;
      for (let i = 0; i <= 72; i++) {
        const la = lat != null ? lat : -90 + i * 2.5, ln = lng != null ? lng : -180 + i * 5;
        const p = this.project(la, ln, R, cx, cy, tilt);
        if (p.z < 0) { started = false; continue; }
        if (!started) { c.moveTo(p.x, p.y); started = true; } else c.lineTo(p.x, p.y);
      }
      c.stroke();
    }
  };

  /* ---------- 背景マネージャ ---------- */
  const Background = {
    assets: [], el: null, current: '',
    init() {
      this.el = document.getElementById('bg-layer');
      this.video = document.getElementById('bg-video');
      this.frame = document.getElementById('bg-frame');
      Globe.init(document.getElementById('bg-globe'));
    },
    setAssets(list) { this.assets = list || []; },
    /** 繋がっている国コード一覧から最適な動画を選ぶ：「JP-US」→「US」→「default」 */
    show(countries) {
      Globe.setCountries(countries);
      const cs = [...new Set(countries)];
      const keys = [];
      if (cs.length >= 2) { keys.push(cs[0] + '-' + cs[1], cs[1] + '-' + cs[0]); }
      cs.slice().reverse().forEach(c => keys.push(c));
      keys.push('default');
      const asset = keys.map(k => this.assets.find(a => a.key === k)).find(a => a && (a.videoUrl || a.previewUrl));
      const label = document.getElementById('bg-label');
      if (label) label.textContent = asset ? '🎬 ' + (asset.label || asset.key) : '🌏 3D地球儀';
      if (!asset) return this._globe();
      if (this.current === asset.key) return;
      this.current = asset.key;
      if (asset.videoUrl) {
        this.frame.hidden = true; this.frame.src = 'about:blank';
        this.video.hidden = false;
        this.video.onerror = () => { asset.previewUrl ? this._frame(asset.previewUrl) : this._globe(); };
        this.video.src = asset.videoUrl;
        this.video.play().catch(() => {});
      } else this._frame(asset.previewUrl);
    },
    _frame(url) { this.video.hidden = true; this.video.removeAttribute('src'); this.frame.hidden = false; this.frame.src = url; },
    _globe() { this.current = ''; this.video.hidden = true; this.video.removeAttribute('src'); this.frame.hidden = true; this.frame.src = 'about:blank'; }
  };

  window.Globe = Globe;
  window.Background = Background;
})();
