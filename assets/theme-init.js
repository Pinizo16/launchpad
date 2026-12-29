(function () {
        try {
          var saved = (location.pathname.indexOf('/docs/') === 0 && localStorage.getItem('launchpad_theme'))
            || localStorage.getItem('lp-landing-theme');
          var theme = saved === 'light' || saved === 'dark'
            ? saved
            : (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
          document.documentElement.dataset.theme = theme;
          var meta = document.getElementById('themeMeta');
          if (meta) meta.setAttribute('content', theme === 'dark' ? '#0f1117' : '#f4f5f7');
        } catch (e) {}
      })();
