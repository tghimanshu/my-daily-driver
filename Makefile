dev:
	python3 -m backend.app

check:
	python3 -m py_compile backend/*.py backend/integrations/*.py
