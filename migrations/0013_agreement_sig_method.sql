-- TorqEvents can type its signature on sponsor agreements; record which method was used.
ALTER TABLE biz_agreements ADD COLUMN torq_sig_method TEXT;
