-- Signers can type their signature instead of drawing it. We record which they used.
ALTER TABLE hire_docs ADD COLUMN sig_method TEXT;
ALTER TABLE hire_packets ADD COLUMN torq_sig_method TEXT;
