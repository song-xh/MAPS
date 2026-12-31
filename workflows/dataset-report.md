# Review a dataset report

Run after changing an import adapter, a built-in catalog entry, the report or the experiment preview.

Open **Data Center** and the experiment builder for the same dataset version. Inspect Synthetic, a built-in city, a recent daily import and an older table. When available, use Chengdu, Shanghai, Shanghai 16, New York and both Haikou imports. Inspect the map, dates, sample values, field origins, counts, hourly profile and quality information in the shared report.

Compare the 24 hourly counts with accepted orders for the same scope. Review raw rows and discarded rows separately. A generator describes its rules. A table without dates identifies its original platforms. Reopen a legacy import and check that the profile is reusable and its normalized orders remain unchanged.

Choose one time window and a smaller sample. Confirm the builder distinguishes available orders from requested counts. Report the asset version and scope with any discrepancies. Run `.venv/Scripts/python.exe -m pytest -q workbench_tests/test_catalog.py` for the stored report cases.
