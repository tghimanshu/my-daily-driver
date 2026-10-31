dev:
	python3 app.py

test:
	python3 -m unittest test_dashboard test_vault test_profiles

hash-password:
	python3 app.py hash-password

check:
	python3 -m py_compile app.py vault.py profiles.py pomodoro.py *_integration.py integration.py
	for f in static/js/*.js static/js/pages/*.js; do node --check "$$f" || exit 1; done
