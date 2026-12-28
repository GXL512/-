Component({
  properties: {
    state: {
      type: Number,
      value: 0
    },
    progress: {
      type: Number,
      value: 0
    },
    connected: {
      type: Boolean,
      value: false
    }
  },

  data: {
    panelStyle: '',
    armStyle: '',
    active: false,
    moving: false
  },

  observers: {
    'state, progress': function () {
      this._refresh();
    }
  },

  lifetimes: {
    attached() {
      this._refresh();
    }
  },

  methods: {
    _refresh() {
      const state = Number(this.data.state) || 0;
      const progress = Math.max(0, Math.min(100, Number(this.data.progress) || 0));

      let rise = 0;
      let unfold = 0;
      if (state === 2) {
        rise = 1;
        unfold = 1;
      } else if (state === 1) {
        rise = Math.min(1, progress / 50);
        unfold = Math.max(0, Math.min(1, (progress - 50) / 50));
      } else if (state === 3) {
        const fold = Math.min(1, progress / 50);
        const lower = Math.max(0, Math.min(1, (progress - 50) / 50));
        rise = 1 - lower;
        unfold = 1 - fold;
      }

      const scaleX = 0.30 + 0.70 * unfold;
      const translateY = -(rise * 68);

      this.setData({
        panelStyle: 'transform: translateY(' + translateY.toFixed(1) + 'rpx) scaleX(' + scaleX.toFixed(3) + ');',
        armStyle: 'height: ' + (rise * 64).toFixed(1) + 'rpx; opacity: ' + (0.2 + 0.8 * rise).toFixed(2) + ';',
        active: state === 2,
        moving: state === 1 || state === 3
      });
    }
  }
});
