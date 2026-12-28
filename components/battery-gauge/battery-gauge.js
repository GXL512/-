Component({
  properties: {
    percent: {
      type: Number,
      value: 0
    },
    connected: {
      type: Boolean,
      value: false
    },
    voltageText: {
      type: String,
      value: '--'
    },
    statusText: {
      type: String,
      value: '未连接'
    },
    statusTone: {
      type: String,
      value: 'idle'
    },
    charging: {
      type: Boolean,
      value: false
    }
  },

  data: {
    ringStyle: '',
    displayPercent: '--'
  },

  observers: {
    'percent, connected': function () {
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
      const raw = Number(this.data.percent);
      const connected = !!this.data.connected;
      const percent = isNaN(raw) ? 0 : Math.max(0, Math.min(100, raw));

      let color = '#34d399';
      if (percent <= 20) {
        color = '#f87171';
      } else if (percent <= 50) {
        color = '#fbbf24';
      }
      const deg = connected ? Math.round(percent * 3.6) : 0;
      const ringStyle = 'background: conic-gradient(' + color + ' ' + deg + 'deg, rgba(255,255,255,0.08) ' + deg + 'deg 360deg);';

      this.setData({
        ringStyle: ringStyle,
        displayPercent: connected ? String(Math.round(percent)) : '--'
      });
    }
  }
});
