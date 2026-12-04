(function () {
  var KEYBOARD_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1234567890'];

  function hasRepetitionOrSequence(password) {
    if (/(.)\1\1/.test(password)) return true;
    var lower = password.toLowerCase();
    for (var i = 0; i <= lower.length - 3; i += 1) {
      var a = lower.charCodeAt(i);
      var b = lower.charCodeAt(i + 1);
      var c = lower.charCodeAt(i + 2);
      var isAlpha = (a >= 97 && a <= 122 && b >= 97 && b <= 122 && c >= 97 && c <= 122);
      var isDigit = (a >= 48 && a <= 57 && b >= 48 && b <= 57 && c >= 48 && c <= 57);
      if ((isAlpha || isDigit) && ((b - a === 1 && c - b === 1) || (b - a === -1 && c - b === -1))) {
        return true;
      }
      var slice = lower.slice(i, i + 3);
      for (var r = 0; r < KEYBOARD_ROWS.length; r += 1) {
        var row = KEYBOARD_ROWS[r];
        var rev = row.split('').reverse().join('');
        if (row.indexOf(slice) !== -1 || rev.indexOf(slice) !== -1) {
          return true;
        }
      }
    }
    return false;
  }

  function countCharacterTypes(password) {
    var count = 0;
    if (/[a-z]/.test(password)) count += 1;
    if (/[A-Z]/.test(password)) count += 1;
    if (/[0-9]/.test(password)) count += 1;
    if (/[^a-zA-Z0-9]/.test(password)) count += 1;
    return count;
  }

  function extractUserTokens(identifier) {
    if (!identifier) return [];
    var trimmed = String(identifier).trim().toLowerCase();
    if (!trimmed) return [];
    var raw = [];
    var at = trimmed.indexOf('@');
    if (at > 0) {
      var local = trimmed.slice(0, at);
      raw.push(local);
      var parts = local.split(/[._+-]+/);
      for (var i = 0; i < parts.length; i += 1) raw.push(parts[i]);
    } else {
      raw.push(trimmed);
      var segs = trimmed.split(/[._+-]+/);
      for (var j = 0; j < segs.length; j += 1) raw.push(segs[j]);
      var digits = trimmed.replace(/[\s\-()+]+/g, '');
      if (/^\d{7,15}$/.test(digits)) {
        raw.push(digits);
        if (/^861[3-9]\d{9}$/.test(digits)) raw.push(digits.slice(2));
      }
    }
    var seen = Object.create(null);
    var out = [];
    for (var k = 0; k < raw.length; k += 1) {
      if (raw[k].length >= 3 && !seen[raw[k]]) {
        seen[raw[k]] = true;
        out.push(raw[k]);
      }
    }
    return out;
  }

  function containsUserInfo(password, identifier) {
    var tokens = extractUserTokens(identifier);
    if (!tokens.length) return false;
    var lower = password.toLowerCase();
    for (var i = 0; i < tokens.length; i += 1) {
      if (lower.indexOf(tokens[i]) !== -1) return true;
    }
    return false;
  }

  function parsePolicy(node) {
    try {
      return JSON.parse(node.getAttribute('data-password-policy') || '{}');
    } catch (_err) {
      return {};
    }
  }

  function initPasswordField(container) {
    var form = container.closest('form') || document;
    var passwordInput = form.querySelector('#password');
    if (!passwordInput) return;
    var confirmInput = form.querySelector('#confirm-password');
    var confirmFeedback = form.querySelector('#confirm-password-feedback');
    var identifierInput = form.querySelector('#verified-account, #identifier, #username');
    var policy = parsePolicy(container);
    var minLength = Number(policy.minLength) > 0 ? Number(policy.minLength) : 8;
    var maxLength = Number(policy.maxLength) > 0 ? Number(policy.maxLength) : 256;
    var charTypesMin = Number(policy.characterTypesMin) > 0 ? Number(policy.characterTypesMin) : 1;
    var rejectSequences = policy.rejectSequences !== false;
    var rejectUserInfo = policy.rejectUserInfo !== false;

    var strengthBox = container.querySelector('[data-password-strength]');
    var strengthLabel = strengthBox ? strengthBox.querySelector('.password-strength-label') : null;
    var passedBox = container.querySelector('[data-password-passed]');
    var expandBtn = container.querySelector('[data-password-expand]');
    var rulesBody = container.querySelector('[data-password-rules-body]');
    var forceExpanded = false;

    if (expandBtn) {
      expandBtn.addEventListener('click', function () {
        forceExpanded = !forceExpanded;
        expandBtn.textContent = forceExpanded ? '收起' : '查看规则';
        evaluate();
      });
    }

    function currentIdentifier() {
      if (identifierInput && identifierInput.value) return identifierInput.value;
      return container.getAttribute('data-password-user-info') || '';
    }

    function setRuleState(name, state) {
      var item = container.querySelector('[data-rule="' + name + '"]');
      if (item) item.setAttribute('data-state', state);
    }

    function computeStrength(value, allOk) {
      if (!value) return 0;
      if (!allOk) return 1;
      var types = countCharacterTypes(value);
      if (value.length >= 12 && types >= 3) return 3;
      if (value.length >= 10 && types >= 2) return 2;
      return types >= 3 ? 2 : 1;
    }

    function evaluate() {
      var value = passwordInput.value || '';
      var hasValue = value.length > 0;
      var codePointLength = Array.from(value).length;
      var lengthOk = codePointLength >= minLength && codePointLength <= maxLength;
      var asciiOk = /^[\x20-\x7E]*$/.test(value);
      var typesOk = countCharacterTypes(value) >= charTypesMin;
      var sequenceOk = !rejectSequences || !hasRepetitionOrSequence(value);
      var userInfoOk = !rejectUserInfo || !containsUserInfo(value, currentIdentifier());

      setRuleState('length', hasValue ? (lengthOk ? 'pass' : 'fail') : 'idle');
      setRuleState('ascii', hasValue ? (asciiOk ? 'pass' : 'fail') : 'idle');
      if (charTypesMin > 1) {
        setRuleState('charTypes', hasValue ? (typesOk ? 'pass' : 'fail') : 'idle');
      }
      if (rejectSequences) {
        setRuleState('sequence', hasValue ? (sequenceOk ? 'pass' : 'fail') : 'idle');
      }
      if (rejectUserInfo) {
        setRuleState('userInfo', hasValue ? (userInfoOk ? 'pass' : 'fail') : 'idle');
      }

      var allOk = lengthOk && asciiOk && typesOk && sequenceOk && userInfoOk;
      if (hasValue) {
        passwordInput.setAttribute('aria-invalid', allOk ? 'false' : 'true');
      } else {
        passwordInput.removeAttribute('aria-invalid');
      }

      if (strengthBox) {
        if (hasValue) {
          var level = computeStrength(value, allOk);
          strengthBox.hidden = false;
          strengthBox.setAttribute('data-level', String(level));
          if (strengthLabel) {
            strengthLabel.textContent = level === 3 ? '强' : level === 2 ? '中' : '弱';
          }
        } else {
          strengthBox.hidden = true;
          strengthBox.removeAttribute('data-level');
        }
      }
      if (passedBox && rulesBody) {
        var collapse = hasValue && allOk && !forceExpanded;
        passedBox.hidden = !(hasValue && allOk);
        rulesBody.hidden = collapse;
        if (container.setAttribute) {
          container.setAttribute('data-collapsed', collapse ? 'true' : 'false');
        }
      }

      if (confirmInput && confirmFeedback) {
        var confirmVal = confirmInput.value || '';
        if (!confirmVal.length) {
          confirmFeedback.textContent = '';
          confirmFeedback.removeAttribute('data-state');
          confirmInput.removeAttribute('aria-invalid');
        } else if (confirmVal === value) {
          confirmFeedback.textContent = '两次输入的密码一致';
          confirmFeedback.setAttribute('data-state', 'pass');
          confirmInput.setAttribute('aria-invalid', 'false');
        } else {
          confirmFeedback.textContent = '两次输入的密码不一致';
          confirmFeedback.setAttribute('data-state', 'fail');
          confirmInput.setAttribute('aria-invalid', 'true');
        }
      }
    }

    passwordInput.addEventListener('input', evaluate);
    if (confirmInput) confirmInput.addEventListener('input', evaluate);
    if (identifierInput) identifierInput.addEventListener('input', evaluate);
    evaluate();
  }

  function initToggles() {
    var buttons = document.querySelectorAll('[data-password-toggle]');
    for (var i = 0; i < buttons.length; i += 1) {
      (function (button) {
        var targetId = button.getAttribute('data-password-toggle');
        var input = targetId ? document.getElementById(targetId) : null;
        if (!input) return;
        button.addEventListener('click', function () {
          var showing = input.type === 'text';
          input.type = showing ? 'password' : 'text';
          button.textContent = showing ? '显示' : '隐藏';
          button.setAttribute('aria-pressed', showing ? 'false' : 'true');
        });
      })(buttons[i]);
    }
  }

  function initOtpInputs() {
    if (typeof document.createElement !== 'function') return;
    var inputs = document.querySelectorAll('[data-otp-input]');
    for (var i = 0; i < inputs.length; i += 1) {
      (function (input) {
        var len = Number(input.getAttribute('data-otp-input')) || 6;
        var autoSubmit = input.getAttribute('data-auto-submit') === 'true';
        var parent = input.parentNode;
        if (!parent || typeof parent.insertBefore !== 'function') return;
        var wrap = document.createElement('div');
        wrap.className = 'otp-group';
        parent.insertBefore(wrap, input);
        wrap.appendChild(input);
        input.className = (input.className ? input.className + ' ' : '') + 'otp-native-input';
        var cells = [];
        for (var c = 0; c < len; c += 1) {
          var cell = document.createElement('div');
          cell.className = 'otp-cell';
          cell.setAttribute('aria-hidden', 'true');
          wrap.appendChild(cell);
          cells.push(cell);
        }
        var submitted = false;
        function sync(focused) {
          var raw = (input.value || '').replace(/\s+/g, '').slice(0, len);
          if (raw !== input.value) input.value = raw;
          var activeIdx = Math.min(raw.length, len - 1);
          for (var j = 0; j < len; j += 1) {
            var ch = raw.charAt(j);
            cells[j].textContent = ch;
            cells[j].setAttribute('data-filled', ch ? 'true' : 'false');
            cells[j].setAttribute('data-active', focused && j === activeIdx ? 'true' : 'false');
          }
          if (autoSubmit && !submitted && /^\d{6}$/.test(raw) && input.form) {
            submitted = true;
            if (typeof input.form.requestSubmit === 'function') input.form.requestSubmit();
            else input.form.submit();
          }
        }
        input.addEventListener('input', function () { sync(true); });
        input.addEventListener('focus', function () { sync(true); });
        input.addEventListener('blur', function () { sync(false); });
        sync(false);
      })(inputs[i]);
    }
  }

  function init() {
    var containers = document.querySelectorAll('[data-password-policy]');
    for (var i = 0; i < containers.length; i += 1) {
      initPasswordField(containers[i]);
    }
    initToggles();
    initOtpInputs();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
