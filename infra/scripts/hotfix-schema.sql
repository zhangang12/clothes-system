-- =============================================================================
-- I9 服装制造管理系统 — 存量库结构热修复（幂等，可反复执行）
-- -----------------------------------------------------------------------------
-- 背景：生产为 synchronize:false 且无 migration，init.sql 仅在「全新空库」执行；
--       本季度新增的表/列不会落到已有生产库 → 接口大面积
--       "Unknown column" / "Table doesn't exist"。
-- 作用：把已有生产库结构补齐到与当前应用实体一致。
-- 安全：所有语句幂等——已存在的表/列自动跳过；MODIFY 重复执行为等价无害操作。
--       不删除、不改窄任何既有列，不触碰业务数据。
-- 用法：见 upgrade-db.sh（会先自动备份再执行）；或手工：
--       docker exec -i i9_mysql mysql -uroot -p"$PW" i9_clothes < hotfix-schema.sql
-- =============================================================================

-- ── 幂等助手 ─────────────────────────────────────────────────────
DROP PROCEDURE IF EXISTS _i9_add_col;
DROP PROCEDURE IF EXISTS _i9_modify_col;
DROP PROCEDURE IF EXISTS _i9_add_index;
DROP PROCEDURE IF EXISTS _i9_add_unique;
DROP PROCEDURE IF EXISTS _i9_sync_col;
DROP PROCEDURE IF EXISTS _i9_run_if_col;
DELIMITER $$

-- 仅当列不存在时 ADD COLUMN
CREATE PROCEDURE _i9_add_col(IN p_tbl VARCHAR(64), IN p_col VARCHAR(64), IN p_ddl TEXT)
BEGIN
  IF (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_tbl AND COLUMN_NAME = p_col) = 0 THEN
    SET @sql = CONCAT('ALTER TABLE `', p_tbl, '` ADD COLUMN `', p_col, '` ', p_ddl);
    PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
  END IF;
END $$

-- 仅当列存在时 MODIFY COLUMN（枚举扩值 / 放宽约束 / 加宽长度）
CREATE PROCEDURE _i9_modify_col(IN p_tbl VARCHAR(64), IN p_col VARCHAR(64), IN p_ddl TEXT)
BEGIN
  IF (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_tbl AND COLUMN_NAME = p_col) = 1 THEN
    SET @sql = CONCAT('ALTER TABLE `', p_tbl, '` MODIFY COLUMN `', p_col, '` ', p_ddl);
    PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
  END IF;
END $$

-- 仅当索引不存在时 ADD INDEX
CREATE PROCEDURE _i9_add_index(IN p_tbl VARCHAR(64), IN p_idx VARCHAR(64), IN p_cols VARCHAR(200))
BEGIN
  IF (SELECT COUNT(*) FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_tbl AND INDEX_NAME = p_idx) = 0 THEN
    SET @sql = CONCAT('ALTER TABLE `', p_tbl, '` ADD INDEX `', p_idx, '` (', p_cols, ')');
    PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
  END IF;
END $$

CREATE PROCEDURE _i9_add_unique(IN p_tbl VARCHAR(64), IN p_idx VARCHAR(64), IN p_cols VARCHAR(200))
BEGIN
  -- 若存量数据已有重复值(旧 bug 允许过),ADD UNIQUE 会失败;用 CONTINUE HANDLER 兜住,
  -- 仅告警不中断发版(应用层查重仍在;清理重复数据后可重跑本脚本补加索引)。
  DECLARE CONTINUE HANDLER FOR SQLEXCEPTION
    SELECT CONCAT('WARN: 无法为 ', p_tbl, '.', p_idx, ' 加唯一索引,可能存在重复值,清理后重跑') AS _i9_warn;
  IF (SELECT COUNT(*) FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_tbl AND INDEX_NAME = p_idx) = 0 THEN
    SET @sql = CONCAT('ALTER TABLE `', p_tbl, '` ADD UNIQUE INDEX `', p_idx, '` (', p_cols, ')');
    PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
  END IF;
END $$


-- 仅当列存在且当前类型 ≠ 目标类型时 MODIFY(全量结构同步用;类型一致跳过,幂等)
CREATE PROCEDURE _i9_sync_col(IN p_tbl VARCHAR(64), IN p_col VARCHAR(64), IN p_type TEXT, IN p_ddl TEXT)
BEGIN
  DECLARE cur TEXT DEFAULT NULL;
  SELECT COLUMN_TYPE INTO cur FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_tbl AND COLUMN_NAME = p_col LIMIT 1;
  IF cur IS NOT NULL AND LOWER(REPLACE(cur, ' ', '')) <> LOWER(REPLACE(p_type, ' ', '')) THEN
    SET @sql = CONCAT('ALTER TABLE `', p_tbl, '` MODIFY COLUMN `', p_col, '` ', p_ddl);
    PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
  END IF;
END $$

-- 仅当列存在时执行任意语句(枚举旧值映射/收窄前截断等数据迁移用)
CREATE PROCEDURE _i9_run_if_col(IN p_tbl VARCHAR(64), IN p_col VARCHAR(64), IN p_stmt TEXT)
BEGIN
  IF (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_tbl AND COLUMN_NAME = p_col) = 1 THEN
    SET @sql = p_stmt;
    PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
  END IF;
END $$

DELIMITER ;


-- ── 枚举语义迁移(极老基线,2026-07-09 生产事故根治)────────────────
-- 老枚举值 → 新枚举值:先把列扩为「旧∪新」并集,把旧值 UPDATE 成新值,
-- 随后 AUTO 段的 _i9_sync_col 会把类型收敛到 HEAD 定义。全部幂等(无旧值时 no-op)。
CALL _i9_modify_col('factory','type',"ENUM('MATERIAL','PROCESS','BOTH','FABRIC','ACCESSORY','OUTSOURCE','FORWARDER','TESTING','EXPORT','OTHER') NOT NULL DEFAULT 'FABRIC'");
-- BOTH(双身份)映射前先补 extra_types 列并记下「加工」身份,避免信息丢失
CALL _i9_add_col('factory','extra_types',"VARCHAR(100) DEFAULT NULL COMMENT '附加身份(逗号分隔,工厂双身份)'");
CALL _i9_run_if_col('factory','type',"UPDATE factory SET extra_types='OUTSOURCE' WHERE type='BOTH' AND (extra_types IS NULL OR extra_types='')");
CALL _i9_run_if_col('factory','type',"UPDATE factory SET type='FABRIC' WHERE type='MATERIAL'");
CALL _i9_run_if_col('factory','type',"UPDATE factory SET type='OUTSOURCE' WHERE type='PROCESS'");
CALL _i9_run_if_col('factory','type',"UPDATE factory SET type='FABRIC' WHERE type='BOTH'");

CALL _i9_modify_col('order_main','status',"ENUM('DRAFT','CONFIRMED','CONTRACTED','PRODUCING','SHIPPED','DONE') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_run_if_col('order_main','status',"UPDATE order_main SET status='DONE' WHERE status='SHIPPED'");

CALL _i9_modify_col('quotation','status',"ENUM('DRAFT','SENT','CONFIRMED','TO_CONTRACT','QUOTED','ADJUSTING','ORDERED') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_run_if_col('quotation','status',"UPDATE quotation SET status='QUOTED' WHERE status='SENT'");
CALL _i9_run_if_col('quotation','status',"UPDATE quotation SET status='ORDERED' WHERE status IN ('CONFIRMED','TO_CONTRACT')");

-- 注意：并集必须包含 HEAD 全部现行值——ABANDONED(废弃)漏掉后，库里一旦有废弃样衣，本句就报
-- ERROR 1265 Data truncated（2026-07-27 发版失败实证，diagnose-hotfix.sh 抓到）
CALL _i9_modify_col('sample_garment','status',"ENUM('PENDING','PATTERN','CONFIRMED','REJECTED','SAMPLING','SHIPPED','RETURNED','RECONCILED','DONE','ORDERED','ABANDONED') NOT NULL DEFAULT 'PENDING'");
CALL _i9_run_if_col('sample_garment','status',"UPDATE sample_garment SET status='SAMPLING' WHERE status='PATTERN'");
CALL _i9_run_if_col('sample_garment','status',"UPDATE sample_garment SET status='DONE' WHERE status='CONFIRMED'");
CALL _i9_run_if_col('sample_garment','status',"UPDATE sample_garment SET status='RETURNED' WHERE status='REJECTED'");

-- ── NOT NULL → NULL 放宽(AUTO 段抓不到,必须手工)────────────────
-- 【为什么 AUTO 段不管用】_i9_sync_col 只比 information_schema 的 COLUMN_TYPE，
-- 而 COLUMN_TYPE 里**不含 NULL/NOT NULL**——`bigint` NOT NULL 与 `bigint` NULL 在它眼里一模一样，
-- 判不出差异就不会 MODIFY，存量库会一直停在 NOT NULL，而新代码允许不填 → INSERT 报
-- 「Field 'order_id' doesn't have a default value」，材料合同一建就 500。所以在这里手工放开。
-- （同类隐患：customer.grade 也有可空性漂移，见 CLAUDE.md 待办；根治要改 _i9_sync_col 的比较口径，
--   但那会让 677 列在首次执行时全量 MODIFY，风险另评估，本轮只精确处理这一列。）
-- 材料合同可不关联订单（2026-08-11 King 反馈 #75：公司挂卡/销样面料本来就没有订单）。
-- 幂等：MODIFY 成同样定义可重复执行；加工/补料合同仍由服务层强制要求订单。
CALL _i9_modify_col('contract','order_id',"BIGINT NULL");

-- ── 反向漂移孤儿列放宽(2026-07-14 生产事故根治:建样衣 POST /samples 必 500)────────────────
-- 根因:重构(e5f6e21)把 sample_garment 旧列 style_name(款式名)换成 style_no,init.sql/实体均不再含该列;
--       但「重构前」装机的生产库上仍残留 style_name VARCHAR(100) NOT NULL 无默认值。现行代码 INSERT 只给
--       style_no、不给 style_name → 严格模式「Field 'style_name' doesn't have a default value」→ 建样衣必 500。
-- 为何漏网:gen-column-sync 只按 HEAD init.sql 补列/同步类型,看不见「生产有、HEAD 无」的反向漂移孤儿列,故从未触及。
-- 修复:仅当该孤儿列存在时放宽为可空(全新装机无此列 → no-op;可幂等重放)。列即废弃、恒 NULL,不影响任何代码路径。
-- 已核对(git diff 重构前基线↔HEAD):sample_garment 其余被删列 season/category/process_req/reject_reason/confirmed_at
--       均为「可空+有默认」,不阻断 INSERT;子表 sample_material 系重构后新建、无孤儿列。故放宽本列即彻底解锁建样衣。
CALL _i9_modify_col('sample_garment','style_name',"VARCHAR(100) NULL DEFAULT NULL COMMENT '(废弃)旧款式名,已由 style_no 取代;保留为可空,避免旧库建样衣 500'");

-- 收窄列先截断,防 MODIFY 因超长数据失败(text → varchar(255))
CALL _i9_run_if_col('settlement_receipt','remark',"UPDATE settlement_receipt SET remark=LEFT(remark,255) WHERE CHAR_LENGTH(remark)>255");

-- ── 结算分批(Q18,2026-07-11):settlement 一单一结算的唯一键 → 普通索引(允许一款/一单多张结算单) ──
SET @has_uk := (SELECT COUNT(*) FROM information_schema.statistics
                 WHERE table_schema = DATABASE() AND table_name = 'settlement' AND index_name = 'uk_order');
SET @sql := IF(@has_uk > 0,
  'ALTER TABLE `settlement` DROP INDEX `uk_order`, ADD KEY `idx_order` (`order_id`)',
  'SELECT 1');
PREPARE _s FROM @sql; EXECUTE _s; DEALLOCATE PREPARE _s;

-- ── 合并开票(2026-10 #135):reconciliation 发票号唯一键 → 普通索引(同一张发票可开多张合同的对账单,同组共用) ──
-- 查重改到程序里加锁做(portal.service _assertInvoiceNoFree);AUTO 段会补 idx_invoice_no / invoice_group 列与索引
SET @has_uk := (SELECT COUNT(*) FROM information_schema.statistics
                 WHERE table_schema = DATABASE() AND table_name = 'reconciliation' AND index_name = 'uk_invoice_no');
SET @sql := IF(@has_uk > 0,
  'ALTER TABLE `reconciliation` DROP INDEX `uk_invoice_no`',
  'SELECT 1');
PREPARE _s FROM @sql; EXECUTE _s; DEALLOCATE PREPARE _s;

-- ── 订单↔合同「材料行级」关联(用户反馈 2026-08-03:订单里标出哪些材料已生成合同)────
-- 列本身 AUTO 段也会补,但索引与存量回填必须在列存在之后跑,故在此显式先补列(幂等,与 AUTO 不冲突)。
CALL _i9_add_col('contract_material','order_material_id',"BIGINT DEFAULT NULL COMMENT '来源订单材料行ID(订单编辑页标记「已生成合同」用;手工建的合同为NULL)'");
CALL _i9_add_index('contract_material','idx_order_material','`order_material_id`');
-- 存量回填:新代码在生成合同时直接写入本列,但历史合同没有。按「同订单 + 同品名 + 合同供应商=订单材料供应商」
-- 反推(合同本就按供应商拆单,该三元组在正常数据下唯一)。多行同值时取 MIN(id) 保证确定性;
-- 只填 NULL 行 → 幂等,可随每次发版重放;匹配不上的(如挂「待定供应商」占位工厂)保持 NULL,前端即显示未标记。
UPDATE contract_material cm
  JOIN contract c ON c.id = cm.contract_id AND c.deleted = 0 AND c.order_id IS NOT NULL
  JOIN factory  f ON f.id = c.factory_id
  JOIN (SELECT order_id, item_name, supplier, MIN(id) AS om_id
          FROM order_material GROUP BY order_id, item_name, supplier) om
    ON om.order_id = c.order_id AND om.item_name = cm.item_name AND om.supplier = f.name
   SET cm.order_material_id = om.om_id
 WHERE cm.order_material_id IS NULL;

SET @i9_new_display_no = NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='factory' AND column_name='display_no');
-- ▼▼ AUTO-GENERATED COLUMN SYNC(gen-column-sync.py 生成,勿手改)▼▼
-- 目的:任意历史版本存量库 → HEAD 结构。①缺整表补表 ②缺列按 HEAD 定义补列 ③缺索引补索引(均幂等)。
-- 注意:NOT NULL 无默认列由 MySQL DDL 隐式默认值填充存量行(数值0/字符串空),优于缺列 500。

CREATE TABLE IF NOT EXISTS `sys_user` (
  `id`           BIGINT       NOT NULL AUTO_INCREMENT COMMENT '主键',
  `username`     VARCHAR(50)  NOT NULL COMMENT '登录用户名',
  `password`     VARCHAR(255) NOT NULL COMMENT '密码(bcrypt)',
  `real_name`    VARCHAR(50)  NOT NULL COMMENT '真实姓名',
  `role`         ENUM('ADMIN','BUSINESS','FINANCE','CASHIER','PATTERNMAKER','SUPERVISOR','SAMPLE_MAKER','SHIPPING') NOT NULL DEFAULT 'BUSINESS',
  `status`       TINYINT      NOT NULL DEFAULT 1 COMMENT '1=启用 0=停用',
  `menu_keys`    JSON         NULL COMMENT '账号级菜单权限(JSON数组);NULL=按角色默认菜单',
  `created_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_username` (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='系统用户';

CREATE TABLE IF NOT EXISTS `sys_sequence` (
  `name`       VARCHAR(64) NOT NULL COMMENT '计数器名(与 Redis seq:* key 同名)',
  `value`      BIGINT      NOT NULL DEFAULT 0 COMMENT '已发出的最大序号(影子计数,Redis 挂时行锁兜底发号)',
  `updated_at` DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='单号发号 DB 兜底(Redis 单点消除:挂了降速不阻断,恢复自动切回)';

CREATE TABLE IF NOT EXISTS `sys_dict` (
  `id`         BIGINT       NOT NULL AUTO_INCREMENT,
  `type`       VARCHAR(40)  NOT NULL COMMENT '字典类别',
  `label`      VARCHAR(100) NOT NULL COMMENT '显示值',
  `value`      VARCHAR(100) DEFAULT NULL COMMENT '附加值(币种字典存默认汇率)',
  `sort`       INT          NOT NULL DEFAULT 0,
  `status`     TINYINT      NOT NULL DEFAULT 1,
  `created_at` DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_type` (`type`),
  UNIQUE KEY `uk_dict_type_label` (`type`,`label`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='通用字典(下拉自填自动累积)';

CREATE TABLE IF NOT EXISTS `supplier_account` (
  `id`            BIGINT       NOT NULL AUTO_INCREMENT,
  `account`       VARCHAR(50)  NOT NULL COMMENT '登录账号',
  `password`      VARCHAR(255) NOT NULL COMMENT '密码(bcrypt)',
  `factory_id`    BIGINT       NOT NULL COMMENT '关联工厂',
  `status`        TINYINT      NOT NULL DEFAULT 1 COMMENT '1=启用 0=禁用',
  `last_login_at` DATETIME     DEFAULT NULL,
  `created_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_account` (`account`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='供应商门户账号';

CREATE TABLE IF NOT EXISTS `factory` (
  `id`             BIGINT        NOT NULL AUTO_INCREMENT,
  `factory_no`     VARCHAR(20)   NOT NULL COMMENT '厂商编号 S001（自动生成/大写/唯一）',
  `display_no`     VARCHAR(20) DEFAULT NULL COMMENT '业务显示编号',
  `type`           ENUM('FABRIC','ACCESSORY','OUTSOURCE','FORWARDER','TESTING','EXPORT','OTHER') NOT NULL DEFAULT 'FABRIC' COMMENT '工厂主身份',
  `extra_types`    VARCHAR(100)   DEFAULT NULL COMMENT '附加身份(逗号分隔,工厂双身份)',
  `seal_url`        VARCHAR(500)  DEFAULT NULL COMMENT '供应商电子章图片(盖章后PDF落款贴章,A3)',
  `can_invoice`    TINYINT       NOT NULL DEFAULT 1 COMMENT '能否开票 1=是 0=否',
  `name`           VARCHAR(100)  NOT NULL COMMENT '厂商名称（唯一）',
  `short_name`     VARCHAR(50)   DEFAULT NULL COMMENT '简称',
  `contact_name`   VARCHAR(50)   DEFAULT NULL COMMENT '主联系人（自动取子表首行）',
  `contact_phone`  VARCHAR(30)   DEFAULT NULL COMMENT '主联系电话（自动取子表首行）',
  `province`       VARCHAR(30)   DEFAULT NULL COMMENT '所在省份',
  `city`           VARCHAR(30)   DEFAULT NULL COMMENT '所在城市',
  `address`        VARCHAR(200)  DEFAULT NULL COMMENT '详细地址',
  `business_scope` VARCHAR(200)  DEFAULT NULL COMMENT '业务范围',
  `grade`               VARCHAR(10)    DEFAULT NULL COMMENT '信用等级A/B/C',
  `develop_date`   DATE          DEFAULT NULL COMMENT '开发时间',
  `bank_name`      VARCHAR(100)  DEFAULT NULL COMMENT '开户银行',
  `bank_account`   VARCHAR(40)   DEFAULT NULL COMMENT '银行帐号',
  `tax_no`         VARCHAR(30)   DEFAULT NULL COMMENT '公司税号',
  `invoice_phone`  VARCHAR(30)   DEFAULT NULL COMMENT '开票电话',
  `invoice_address` VARCHAR(200) DEFAULT NULL COMMENT '开票地址',
  `bank_name2`     VARCHAR(100)  DEFAULT NULL COMMENT '开户银行(2)',
  `bank_account2`  VARCHAR(40)   DEFAULT NULL COMMENT '银行帐号(2)',
  `tax_no2`        VARCHAR(30)   DEFAULT NULL COMMENT '公司税号(2)',
  `invoice_phone2` VARCHAR(30)   DEFAULT NULL COMMENT '开票电话(2)',
  `invoice_address2` VARCHAR(200) DEFAULT NULL COMMENT '开票地址(2)',
  `legal_rep`      VARCHAR(50)   DEFAULT NULL COMMENT '法人代表',
  `registered_capital` BIGINT    DEFAULT NULL COMMENT '注册资金',
  `established_date` DATE        DEFAULT NULL COMMENT '设立时间',
  `annual_sales`   DECIMAL(16,2) DEFAULT NULL COMMENT '年销售额',
  `representative_customers` VARCHAR(200) DEFAULT NULL COMMENT '代表客户',
  `quality_certs`  TEXT          DEFAULT NULL COMMENT '质量证书',
  `remark`         TEXT          DEFAULT NULL COMMENT '备注',
  `last_trade_date` DATE         DEFAULT NULL COMMENT '最后交易日期（列表超期标红）',
  `status`         TINYINT       NOT NULL DEFAULT 1 COMMENT '1=启用 0=停用',
  `created_by`     BIGINT        DEFAULT NULL,
  `created_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted`        TINYINT       NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_factory_no` (`factory_no`),
  UNIQUE KEY `uk_factory_display_no` (`display_no`),
  KEY `idx_type` (`type`),
  KEY `idx_status` (`status`,`deleted`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='工厂/厂商主档';

CREATE TABLE IF NOT EXISTS `factory_contact` (
  `id`          BIGINT       NOT NULL AUTO_INCREMENT,
  `factory_id`  BIGINT       NOT NULL,
  `sort_order`  INT          NOT NULL DEFAULT 0,
  `name`        VARCHAR(50)  DEFAULT NULL COMMENT '姓名',
  `department`  VARCHAR(50)  DEFAULT NULL COMMENT '部门',
  `title`       VARCHAR(50)  DEFAULT NULL COMMENT '职务',
  `phone`       VARCHAR(30)  DEFAULT NULL COMMENT '电话号码',
  `mobile`      VARCHAR(30)  DEFAULT NULL COMMENT '手机号码',
  `email`       VARCHAR(100) DEFAULT NULL COMMENT '电子邮件',
  `remark`      VARCHAR(200) DEFAULT NULL COMMENT '备注',
  PRIMARY KEY (`id`),
  KEY `idx_factory` (`factory_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='工厂联系人明细';

CREATE TABLE IF NOT EXISTS `customer` (
  `id`              BIGINT        NOT NULL AUTO_INCREMENT,
  `customer_no`     VARCHAR(20)   NOT NULL COMMENT '客户编号 CN001（自动生成/唯一）',
  `name`            VARCHAR(100)  NOT NULL COMMENT '客户名称（唯一）',
  `short_name`      VARCHAR(50)   DEFAULT NULL,
  `type`            ENUM('MIDDLEMAN','BUYER','BOTH') NOT NULL DEFAULT 'MIDDLEMAN' COMMENT '客户类型 中间商/最终买家/两者兼任',
  `related_middleman` VARCHAR(200) DEFAULT NULL COMMENT '关联中间商（买家必填，中间商ID逗号串）',
  `trade_country`   VARCHAR(50)   DEFAULT NULL COMMENT '贸易国别',
  `country_region`  VARCHAR(50)   DEFAULT NULL COMMENT '国家区域（随贸易国别带出）',
  `city`            VARCHAR(50)   DEFAULT NULL COMMENT '所在城市',
  `homepage`        VARCHAR(200)  DEFAULT NULL COMMENT '公司主页',
  `address`         VARCHAR(200)  DEFAULT NULL COMMENT '详细地址',
  `price_terms`     VARCHAR(50)   DEFAULT NULL COMMENT '价格条款',
  `settlement_method` VARCHAR(50) DEFAULT NULL COMMENT '结汇方式',
  `grade`           ENUM('A','B','C') DEFAULT NULL COMMENT '信用等级',
  `cooperation_level` VARCHAR(20) DEFAULT NULL COMMENT '合作等级',
  `customer_source` VARCHAR(50)   DEFAULT NULL COMMENT '客户来源',
  `payment_days`    INT           DEFAULT NULL COMMENT '付款期限（天）',
  `business_scope`  VARCHAR(200)  DEFAULT NULL COMMENT '业务范围',
  `salesperson`     VARCHAR(50)   DEFAULT NULL COMMENT '外销员',
  `develop_date`    DATE          DEFAULT NULL COMMENT '开发时间',
  `spare1`          VARCHAR(100)  DEFAULT NULL COMMENT '备用字段1',
  `spare2`          VARCHAR(100)  DEFAULT NULL COMMENT '备用字段2',
  `spare3`          VARCHAR(100)  DEFAULT NULL COMMENT '备用字段3',
  `delivery_address` TEXT         DEFAULT NULL COMMENT '收货地址',
  `front_mark`      TEXT          DEFAULT NULL COMMENT '正面唛头',
  `side_mark`       TEXT          DEFAULT NULL COMMENT '侧面唛头',
  `inner_box_text`  TEXT          DEFAULT NULL COMMENT '内盒文字',
  `customer_remark` TEXT          DEFAULT NULL COMMENT '客户备注',
  `legal_name`      VARCHAR(200)  DEFAULT NULL COMMENT '英文全称（单据抬头，#76）',
  `legal_address`   TEXT          DEFAULT NULL COMMENT '英文正式地址（多行，单据用，#76）',
  `tax_id`          VARCHAR(100)  DEFAULT NULL COMMENT '税号（CNPJ/RUT/CUIT 等原样填，#76）',
  `consignee`       TEXT          DEFAULT NULL COMMENT 'CONSIGNEE 收货人（多行，#76）',
  `notify_party`    TEXT          DEFAULT NULL COMMENT 'NOTIFY PARTY 通知方（多行，#76）',
  `po_mapping`      JSON          DEFAULT NULL COMMENT '客人 PO 列对应（导入时记住，#76）',
  `currency`        VARCHAR(5)    NOT NULL DEFAULT 'USD' COMMENT '主结算币种',
  `status`          TINYINT       NOT NULL DEFAULT 1,
  `commission_rate` DECIMAL(5,2) DEFAULT NULL COMMENT '中间商默认佣金率%(建单带出,P3#36)',
  `remark`          TEXT          DEFAULT NULL,
  `created_by`      BIGINT        DEFAULT NULL,
  `created_at`      DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`      DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted`         TINYINT       NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_customer_no` (`customer_no`),
  KEY `idx_type` (`type`),
  KEY `idx_grade` (`grade`),
  KEY `idx_status` (`status`,`deleted`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='客户主档（机密单据）';

CREATE TABLE IF NOT EXISTS `customer_contact` (
  `id`          BIGINT       NOT NULL AUTO_INCREMENT,
  `customer_id` BIGINT       NOT NULL,
  `sort_order`  INT          NOT NULL DEFAULT 0,
  `name`        VARCHAR(50)  DEFAULT NULL,
  `department`  VARCHAR(50)  DEFAULT NULL,
  `gender`      VARCHAR(2)   DEFAULT NULL COMMENT 'M/F',
  `title`       VARCHAR(50)  DEFAULT NULL,
  `phone`       VARCHAR(30)  DEFAULT NULL,
  `mobile`      VARCHAR(30)  DEFAULT NULL,
  `mobile1`     VARCHAR(30)  DEFAULT NULL,
  `mobile2`     VARCHAR(30)  DEFAULT NULL,
  `email`       VARCHAR(100) DEFAULT NULL,
  `remark`      VARCHAR(200) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_customer` (`customer_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='客户联系人明细';

CREATE TABLE IF NOT EXISTS `customer_bank` (
  `id`           BIGINT       NOT NULL AUTO_INCREMENT,
  `customer_id`  BIGINT       NOT NULL,
  `sort_order`   INT          NOT NULL DEFAULT 0,
  `account_name` VARCHAR(100) DEFAULT NULL COMMENT '开户名称（自动=客户名称）',
  `bank_name`    VARCHAR(100) DEFAULT NULL,
  `bank_account` VARCHAR(40)  DEFAULT NULL,
  `bank_address` VARCHAR(200) DEFAULT NULL,
  `currency`     VARCHAR(20)  DEFAULT NULL,
  `swift_code`   VARCHAR(20)  DEFAULT NULL,
  `remark`       VARCHAR(200) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_customer` (`customer_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='客户开户银行明细';

CREATE TABLE IF NOT EXISTS `customer_express` (
  `id`          BIGINT       NOT NULL AUTO_INCREMENT,
  `customer_id` BIGINT       NOT NULL,
  `sort_order`  INT          NOT NULL DEFAULT 0,
  `company`     VARCHAR(100) DEFAULT NULL COMMENT '快件公司（来自工厂资料）',
  `account`     VARCHAR(50)  DEFAULT NULL,
  `pay_method`  VARCHAR(10)  DEFAULT NULL COMMENT '到付/预付',
  `remark`      VARCHAR(200) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_customer` (`customer_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='客户快件帐号明细';

CREATE TABLE IF NOT EXISTS `customer_grant` (
  `id`          BIGINT   NOT NULL AUTO_INCREMENT,
  `customer_id` BIGINT   NOT NULL,
  `user_id`     BIGINT   NOT NULL COMMENT '被授权用户',
  `can_edit`    TINYINT  NOT NULL DEFAULT 0 COMMENT '0=仅查看 1=可修改',
  `expire_at`   DATE     DEFAULT NULL COMMENT '有效期至(过期授权自动失效,空=永久)',
  `remark`      VARCHAR(200) DEFAULT NULL COMMENT '授权备注',
  `created_by`  BIGINT   DEFAULT NULL COMMENT '授权人(管理员)',
  `created_at`  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_cust_user` (`customer_id`,`user_id`),
  KEY `idx_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='客户机密授权(行级可见:创建人/被授权人/管理员)';

CREATE TABLE IF NOT EXISTS `sample_garment` (
  `id`               BIGINT        NOT NULL AUTO_INCREMENT,
  `sample_no`        VARCHAR(30)   NOT NULL COMMENT 'S-YYYYMMDD-001',
  `categories`       VARCHAR(100)  DEFAULT NULL COMMENT '样衣类别(7类多选,逗号分隔)',
  `customer_id`      BIGINT        NOT NULL COMMENT '中间商客户ID',
  `middleman_name`   VARCHAR(100)  DEFAULT NULL COMMENT '中间商名称(自动)',
  `style_no`         VARCHAR(100)  NOT NULL COMMENT '客户款号(必填)',
  `sample_size`      VARCHAR(100)  DEFAULT NULL COMMENT '样衣尺码(如 38码 / S/M/L)',
  `sample_qty`       INT           DEFAULT NULL COMMENT '样衣数量(件)',
  `buyer_id`         BIGINT        DEFAULT NULL COMMENT '关联最终买家',
  `buyer_name`       VARCHAR(100)  DEFAULT NULL,
  `buyer_no`         VARCHAR(30)   DEFAULT NULL COMMENT '买家编号(自动)',
  `patternmaker_id`  BIGINT        DEFAULT NULL COMMENT '制版师',
  `patternmaker_name` VARCHAR(50)  DEFAULT NULL,
  `maker`            VARCHAR(50)   DEFAULT NULL COMMENT '制单人员',
  `make_date`        DATE          DEFAULT NULL COMMENT '制单日期',
  `ship_sample_date` DATE          DEFAULT NULL COMMENT '寄样日期',
  `recipient`        VARCHAR(50)   DEFAULT NULL COMMENT '收件人',
  `file_location`    VARCHAR(200)  DEFAULT NULL COMMENT '文件位置',
  `garment_remark`   TEXT          DEFAULT NULL COMMENT '成衣备注',
  `image1`           VARCHAR(1000) DEFAULT NULL COMMENT '图片槽1(多图片/PDF/Excel,逗号分隔;下游取首图继承)',
  `image2`           VARCHAR(1000) DEFAULT NULL COMMENT '图片槽2(多图片/PDF/Excel,逗号分隔;下游取首图继承)',
  `image3`           VARCHAR(1000) DEFAULT NULL COMMENT '图片槽3(多图片/PDF/Excel,逗号分隔)',
  `material_ship_no`   VARCHAR(50)  DEFAULT NULL COMMENT '材料寄出单号(触发推送版师)',
  `material_ship_date` DATE         DEFAULT NULL COMMENT '材料寄出日期(自动)',
  `return_no`        VARCHAR(50)   DEFAULT NULL COMMENT '寄回快递单号(版师)',
  `return_date`      DATE          DEFAULT NULL COMMENT '寄回日期(自动)',
  `feedback_attachments` VARCHAR(500) DEFAULT NULL COMMENT '样衣意见附件(客户反馈图/PDF,多文件逗号分隔)',
  `piece_count`      INT           DEFAULT NULL COMMENT '件数(版师)',
  `labor_unit_price` DECIMAL(12,2) DEFAULT NULL COMMENT '版师工时单价CNY',
  `labor_amount`     DECIMAL(14,2) DEFAULT NULL COMMENT '工时金额CNY=件数×单价',
  `status`         ENUM('PENDING','SAMPLING','SHIPPED','RETURNED','RECONCILED','DONE','ORDERED','ABANDONED') NOT NULL DEFAULT 'PENDING',
  `version`          INT           NOT NULL DEFAULT 1,
  `created_by`       BIGINT        NOT NULL,
  `created_at`       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted`          TINYINT       NOT NULL DEFAULT 0,
  `company_id` BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类',
  KEY `idx_company_id` (`company_id`),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_sample_no` (`sample_no`),
  KEY `idx_customer` (`customer_id`),
  KEY `idx_patternmaker` (`patternmaker_id`),
  KEY `idx_status` (`status`,`deleted`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='样衣管理';

CREATE TABLE IF NOT EXISTS `sample_quote_source` (
  `company_id` BIGINT NOT NULL,
  `quote_id`   BIGINT NOT NULL,
  `sample_id`  BIGINT NOT NULL,
  `created_sample` TINYINT NOT NULL DEFAULT 1 COMMENT '1 本次生成样衣，0 沿用原样衣',
  PRIMARY KEY (`company_id`,`quote_id`),
  KEY `idx_imported_sample` (`sample_id`,`quote_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='从报价导入的本主体样衣';

CREATE TABLE IF NOT EXISTS `sample_material` (
  `id`            BIGINT        NOT NULL AUTO_INCREMENT,
  `sample_id`     BIGINT        NOT NULL,
  `sort_order`    INT           NOT NULL DEFAULT 0,
  `arrange_date`  DATE          DEFAULT NULL COMMENT '安排日期',
  `item_name`     VARCHAR(100)  DEFAULT NULL COMMENT '品名',
  `width`         VARCHAR(30)   DEFAULT NULL COMMENT '门幅',
  `colors`        VARCHAR(200)  DEFAULT NULL COMMENT '颜色(动态多列,逗号分隔)',
  `part`          VARCHAR(200)  DEFAULT NULL COMMENT '部位(多部位拼接可长)',
  `composition`   VARCHAR(100)  DEFAULT NULL COMMENT '成份',
  `code_band`     VARCHAR(50)   DEFAULT NULL COMMENT '码带',
  `zipper_length` VARCHAR(30)   DEFAULT NULL COMMENT '拉链长度(版师)',
  `zipper_teeth`  VARCHAR(50)   DEFAULT NULL COMMENT '拉齿(如"配色")',
  `puller`        VARCHAR(50)   DEFAULT NULL COMMENT '拉头',
  `unit`          VARCHAR(20)   DEFAULT NULL COMMENT '计量单位',
  `qty`           DECIMAL(15,4) DEFAULT NULL COMMENT '数量',
  `gram_weight`   VARCHAR(30)   DEFAULT NULL COMMENT '克重(如350gsm)',
  `size`          VARCHAR(50)   DEFAULT NULL COMMENT '尺寸(长×宽)',
  `ref_price`     DECIMAL(15,4) DEFAULT NULL COMMENT '参考价格',
  `actual_usage`  DECIMAL(12,4) DEFAULT NULL COMMENT '实际耗用(版师)',
  `supplier_id`   BIGINT        DEFAULT NULL COMMENT '供应商编号',
  `supplier_name` VARCHAR(100)  DEFAULT NULL COMMENT '供应商名称(自动)',
  `image`         VARCHAR(255)  DEFAULT NULL,
  `remark`        VARCHAR(200)  DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_sample` (`sample_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='样衣材料明细';

CREATE TABLE IF NOT EXISTS `sample_ship_round` (
  `id`               BIGINT        NOT NULL AUTO_INCREMENT,
  `sample_id`        BIGINT        NOT NULL,
  `sort_order`       INT           NOT NULL DEFAULT 0,
  `round_no`         INT           DEFAULT NULL COMMENT '轮次',
  `size`             VARCHAR(50)   DEFAULT NULL COMMENT '样衣尺码',
  `qty`              INT           DEFAULT NULL COMMENT '数量(件)',
  `ship_date`        DATE          DEFAULT NULL COMMENT '寄样日期(业务)',
  `ship_no`          VARCHAR(50)   DEFAULT NULL COMMENT '寄样单号(业务)',
  `return_date`      DATE          DEFAULT NULL COMMENT '寄回日期(版师)',
  `labor_unit_price` DECIMAL(12,2) DEFAULT NULL COMMENT '工价单价(版师)',
  `labor_amount`     DECIMAL(14,2) DEFAULT NULL COMMENT '工价金额=数量×单价',
  `remark`           VARCHAR(200)  DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_sample` (`sample_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='样衣寄样多轮跟踪';

CREATE TABLE IF NOT EXISTS `sample_version` (
  `id`           BIGINT       NOT NULL AUTO_INCREMENT,
  `sample_id`    BIGINT       NOT NULL,
  `version`      INT          NOT NULL COMMENT '版次号',
  `action`       VARCHAR(40)  NOT NULL COMMENT 'PUSH/PATTERNMAKER_SAVE/SHIP/COMPLETE/COPY',
  `operator_id`  BIGINT       NOT NULL COMMENT '操作人',
  `remark`       TEXT         DEFAULT NULL,
  `attachments`  JSON         DEFAULT NULL,
  `created_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_sample_version` (`sample_id`,`version`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='样衣变更记录';

CREATE TABLE IF NOT EXISTS `quote_user_hidden` (
  `quote_id` BIGINT NOT NULL,
  `company_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  PRIMARY KEY (`quote_id`,`company_id`,`user_id`),
  KEY `idx_quote_hidden_user` (`company_id`,`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='个人报价收起记录';

CREATE TABLE IF NOT EXISTS `quotation` (
  `id`               BIGINT         NOT NULL AUTO_INCREMENT,
  `quote_no`         VARCHAR(20)    NOT NULL COMMENT 'Q-YYYYMMDD-001',
  `inquiry_date`     DATE           DEFAULT NULL COMMENT '询价日期',
  `sample_id`        BIGINT         DEFAULT NULL COMMENT '关联样衣',
  `sample_no`        VARCHAR(30)    DEFAULT NULL,
  `customer_id`      BIGINT         NOT NULL COMMENT '中间商客户ID',
  `middleman_name`   VARCHAR(100)   DEFAULT NULL COMMENT '中间商名称(自动)',
  `buyer_id`         BIGINT         DEFAULT NULL COMMENT '最终买家',
  `buyer_name`       VARCHAR(100)   DEFAULT NULL,
  `buyer_no`         VARCHAR(30)    DEFAULT NULL COMMENT '买家编号(自动)',
  `style_no`         VARCHAR(100)   DEFAULT NULL COMMENT '客户款号',
  `middleman_contact` VARCHAR(50)   DEFAULT NULL COMMENT '中间商联系人',
  `settlement_category` VARCHAR(30) DEFAULT NULL COMMENT '结算类别(自动)',
  `currency`         VARCHAR(5)     NOT NULL DEFAULT 'USD' COMMENT '外销币种',
  `exchange_rate`    DECIMAL(12,4)  NOT NULL DEFAULT 1 COMMENT '汇率',
  `trade_country`    VARCHAR(50)    DEFAULT NULL COMMENT '贸易国别',
  `settlement_method` VARCHAR(50)   DEFAULT NULL COMMENT '结汇方式',
  `price_terms`      VARCHAR(50)    DEFAULT NULL COMMENT '价格条款',
  `salesperson`      VARCHAR(50)    DEFAULT NULL COMMENT '外销员',
  `profit_rate`      DECIMAL(6,2)   NOT NULL DEFAULT 0 COMMENT '利润率%',
  `quote_qty`        INT            DEFAULT NULL COMMENT '报价数量',
  `image1`           VARCHAR(255)   DEFAULT NULL,
  `image2`           VARCHAR(255)   DEFAULT NULL,
  `attachments`      TEXT           DEFAULT NULL COMMENT '附件资料(PDF等,逗号分隔多份;只存档,不进打印/导出;10-01 #161/#162)',
  `rmb_total`        DECIMAL(16,2)  DEFAULT NULL COMMENT '报价人民币价格(含利润率)',
  `usd_total`        DECIMAL(16,2)  DEFAULT NULL COMMENT '报价美元价格',
  `total_remark`     TEXT           DEFAULT NULL COMMENT '备注说明',
  `status`           ENUM('DRAFT','QUOTED','ADJUSTING','ORDERED','VOID') NOT NULL DEFAULT 'DRAFT',
  `approval_status`  ENUM('NONE','PENDING','APPROVED') NOT NULL DEFAULT 'NONE' COMMENT '金额阈值审批',
  `approved_by`      BIGINT       DEFAULT NULL,
  `approved_at`      DATETIME     DEFAULT NULL,
  `remark`           TEXT           DEFAULT NULL,
  `created_by`       BIGINT         NOT NULL,
  `content_updated_at` DATETIME DEFAULT NULL COMMENT '内容级修改时间(仅编辑写入)——下游源报价已变更标记(P2)',
  `created_at`       DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted`          TINYINT        NOT NULL DEFAULT 0,
  `company_id` BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类',
  KEY `idx_company_id` (`company_id`),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_quote_no` (`quote_no`),
  KEY `idx_customer` (`customer_id`),
  KEY `idx_status` (`status`,`deleted`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='客户报价';

CREATE TABLE IF NOT EXISTS `quotation_item` (
  `id`             BIGINT         NOT NULL AUTO_INCREMENT,
  `quote_id`       BIGINT         NOT NULL,
  `sort_order`     INT            NOT NULL DEFAULT 0,
  `part`           VARCHAR(200)   DEFAULT NULL COMMENT '部位',
  `item_name`      VARCHAR(100)   NOT NULL COMMENT '品名',
  `width`          VARCHAR(30)    DEFAULT NULL COMMENT '门幅',
  `puller`         VARCHAR(50)    DEFAULT NULL COMMENT '拉头(样衣带入)',
  `zipper_teeth`   VARCHAR(50)    DEFAULT NULL COMMENT '拉齿(样衣带入)',
  `code_band`      VARCHAR(50)    DEFAULT NULL COMMENT '码带(样衣带入)',
  `color`          VARCHAR(200)    DEFAULT NULL COMMENT '颜色',
  `supplier`       VARCHAR(100)   DEFAULT NULL COMMENT '供应商(PDF隐藏)',
  `sample_material_id` BIGINT     DEFAULT NULL COMMENT '来源样衣材料行ID(供应商精确双向同步)',
  `unit`           VARCHAR(20)    DEFAULT NULL COMMENT '计量单位',
  `quote_usage`    DECIMAL(15,4)  DEFAULT NULL COMMENT '报价耗用',
  `rmb_price`      DECIMAL(15,4)  DEFAULT NULL COMMENT '人民币单价',
  `usd_price`      DECIMAL(15,4)  DEFAULT NULL COMMENT '美金单价(自动)',
  `loss_rate`      DECIMAL(6,2)   NOT NULL DEFAULT 3 COMMENT '损耗%',
  `loss_amount`    DECIMAL(15,4)  DEFAULT NULL COMMENT '含损金额=单价×耗用×(1+损耗)',
  `remark`         VARCHAR(200)   DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_quote` (`quote_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='报价明细';

CREATE TABLE IF NOT EXISTS `quotation_fee` (
  `id`          BIGINT        NOT NULL AUTO_INCREMENT,
  `quote_id`    BIGINT        NOT NULL,
  `sort_order`  INT           NOT NULL DEFAULT 0,
  `fee_name`    VARCHAR(100)  NOT NULL COMMENT '费用名称',
  `rmb_price`   DECIMAL(15,4) DEFAULT NULL COMMENT '人民币单价',
  `usd_price`   DECIMAL(15,4) DEFAULT NULL COMMENT '美金单价(自动)',
  `quote_usage` DECIMAL(15,4) NOT NULL DEFAULT 1 COMMENT '报价耗用',
  PRIMARY KEY (`id`),
  KEY `idx_quote` (`quote_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='报价费用明细';

CREATE TABLE IF NOT EXISTS `order_main` (
  `id`             BIGINT        NOT NULL AUTO_INCREMENT,
  `order_no`       VARCHAR(20)   NOT NULL COMMENT 'O-YYYYMMDD-001',
  `bds_order_no`   VARCHAR(100)  DEFAULT NULL COMMENT 'BDS订单号',
  `customer_po`    VARCHAR(255)  DEFAULT NULL COMMENT '客户PO号(可含多个,逗号分隔——一张订单常跨多个PO)',
  `customer_id`    BIGINT        NOT NULL COMMENT '中间商客户ID',
  `quote_id`       BIGINT        DEFAULT NULL COMMENT '关联报价',
  `style_name`     VARCHAR(100)  DEFAULT NULL,
  `style_no`       VARCHAR(100)  DEFAULT NULL COMMENT '客户款号',
  `middleman_name` VARCHAR(100)  DEFAULT NULL COMMENT '中间商名称(报价带入)',
  `buyer_id`       BIGINT        DEFAULT NULL COMMENT '最终买家',
  `buyer_name`     VARCHAR(100)  DEFAULT NULL,
  `delivery_date`  DATE          DEFAULT NULL COMMENT '约定交期',
  `qty_total`      INT           NOT NULL DEFAULT 0 COMMENT '大货总数量',
  `currency`       VARCHAR(5)    NOT NULL DEFAULT 'USD',
  `unit_price`     DECIMAL(15,4) DEFAULT NULL COMMENT '单品单价',
  `total_amount`   DECIMAL(15,4) DEFAULT NULL COMMENT '总金额',
  `commission_rate` DECIMAL(6,2) NOT NULL DEFAULT 0 COMMENT '佣金%',
  `external_no`  VARCHAR(50) DEFAULT NULL COMMENT '外部单号(在产订单迁移,P3#43)',
  `factory_id`     BIGINT        DEFAULT NULL COMMENT '生产工厂(绑定订单)',
  `salesperson`    VARCHAR(50)   DEFAULT NULL COMMENT '外销员',
  `make_date`      DATE          DEFAULT NULL COMMENT '制单日期',
  `split_mode`     VARCHAR(10)   NOT NULL DEFAULT 'NONE' COMMENT '整单核算模式 NONE/BY_SIZE/BY_COLOR',
  `att_artwork`    TEXT          DEFAULT NULL COMMENT '附件·彩稿(多文件URL逗号分隔)',
  `att_sizechart`  TEXT          DEFAULT NULL COMMENT '附件·大货尺寸表',
  `att_board`      TEXT          DEFAULT NULL COMMENT '附件·大货纸板',
  `att_packing`    TEXT          DEFAULT NULL COMMENT '附件·包装资料',
  `att_filling`    TEXT          DEFAULT NULL COMMENT '附件·填充量',
  `att_po`         TEXT          DEFAULT NULL COMMENT '附件·客人 PO 原件（#76）',
  `settled_at`     DATETIME      DEFAULT NULL COMMENT '已结清时间（#76：出口发票张张收齐且结算单全部确认；不改 status 含义）',
  `status`         ENUM('DRAFT','CONFIRMED','CONTRACTED','PRODUCING','DONE') NOT NULL DEFAULT 'DRAFT',
  `approval_status` ENUM('NONE','PENDING','APPROVED') NOT NULL DEFAULT 'NONE' COMMENT '金额阈值审批',
  `approved_by`    BIGINT        DEFAULT NULL,
  `approved_at`    DATETIME      DEFAULT NULL,
  `remark`         TEXT          DEFAULT NULL,
  `created_by`     BIGINT        NOT NULL,
  `content_updated_at` DATETIME DEFAULT NULL COMMENT '内容级修改时间——合同侧源订单已变更标记(P2)',
  `quote_synced_at`    DATETIME DEFAULT NULL COMMENT '最近从报价导入时间——源报价已变更标记(P2)',
  `created_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted`        TINYINT       NOT NULL DEFAULT 0,
  `company_id` BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类',
  KEY `idx_company_id` (`company_id`),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_order_no` (`order_no`),
  KEY `idx_customer` (`customer_id`),
  KEY `idx_status` (`status`,`deleted`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单主表';

CREATE TABLE IF NOT EXISTS `order_size_matrix` (
  `id`          BIGINT   NOT NULL AUTO_INCREMENT,
  `order_id`    BIGINT   NOT NULL,
  `matrix_data` JSON     NOT NULL COMMENT '颜色×尺码矩阵 {colors:[],sizes:[],cells:{}}',
  `updated_at`  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_order` (`order_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单尺码搭配矩阵';

CREATE TABLE IF NOT EXISTS `order_material` (
  `id`             BIGINT         NOT NULL AUTO_INCREMENT,
  `order_id`       BIGINT         NOT NULL,
  `quote_item_id`  BIGINT         DEFAULT NULL COMMENT '来源报价明细',
  `item_name`      VARCHAR(100)   NOT NULL COMMENT '品名(报价带入,可改)',
  `part`           VARCHAR(200)   DEFAULT NULL COMMENT '部位',
  `width`          VARCHAR(50)    DEFAULT NULL COMMENT '门幅/尺寸',
  `color`          VARCHAR(200)   DEFAULT NULL COMMENT '颜色',
  `composition`    VARCHAR(100)   DEFAULT NULL COMMENT '成份',
  `puller`         VARCHAR(50)    DEFAULT NULL COMMENT '拉头(报价带入,可改)',
  `zipper_teeth`   VARCHAR(50)    DEFAULT NULL COMMENT '拉齿(报价带入,可改)',
  `code_band`      VARCHAR(50)    DEFAULT NULL COMMENT '码带(报价带入,可改)',
  `supplier`       VARCHAR(100)   DEFAULT NULL COMMENT '供应商',
  `split_mode`     VARCHAR(10)    NOT NULL DEFAULT 'NONE' COMMENT '拆分 NONE/BY_SIZE/BY_COLOR',
  `size_specs`     JSON           DEFAULT NULL COMMENT '各码尺寸(仅BY_SIZE) {"S":"50","M":"52"};空=各码同尺寸',
  `unit`           VARCHAR(20)    DEFAULT NULL,
  `net_usage`      DECIMAL(15,4)  DEFAULT NULL COMMENT '单件耗用',
  `loss_rate`      DECIMAL(6,2)   NOT NULL DEFAULT 3.00 COMMENT '损耗%默认3',
  `loss_usage`     DECIMAL(15,4)  DEFAULT NULL COMMENT '含损单件耗用=单件×(1+损耗)',
  `qty`            INT            DEFAULT NULL COMMENT '大货总数',
  `total_purchase` DECIMAL(15,4)  DEFAULT NULL COMMENT '系统采购量=大货总数×单件×(1+损耗);整数类进1',
  `final_purchase` DECIMAL(15,4)  DEFAULT NULL COMMENT '最终采购量(微调,超±10%确认)',
  `final_purchase_manual` TINYINT DEFAULT NULL COMMENT '最终采购量来源 0=自动/1=手填/null=历史未标注',
  `round_up`       TINYINT        DEFAULT NULL COMMENT '行内取整覆盖 1=强制取整/0=不取整/null=按单位自动',
  `unit_price`     DECIMAL(15,4)  DEFAULT NULL COMMENT '采购单价',
  `budget`         DECIMAL(15,4)  DEFAULT NULL COMMENT '预算=最终采购量×单价',
  `sort_order`     INT            NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `idx_order` (`order_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单用料核算';

CREATE TABLE IF NOT EXISTS `order_shipment` (
  `id`              BIGINT        NOT NULL AUTO_INCREMENT,
  `order_id`        BIGINT        NOT NULL,
  `shipment_date`   DATE          NOT NULL COMMENT '发货日期',
  `qty`             INT           NOT NULL COMMENT '发货件数',
  `cartons`         INT           DEFAULT NULL COMMENT '箱数',
  `tracking_no`     VARCHAR(100)  DEFAULT NULL COMMENT '快递/提单号',
  `remark`          TEXT          DEFAULT NULL,
  `created_by`      BIGINT        NOT NULL,
  `created_at`      DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_order` (`order_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单出货记录';

CREATE TABLE IF NOT EXISTS `contract` (
  `id`                  BIGINT         NOT NULL AUTO_INCREMENT,
  `contract_no`         VARCHAR(40)    NOT NULL COMMENT 'HT-YYYYMMDD-001；补料合同为「补料-母合同号-序号」故留 40',
  `type`                ENUM('MATERIAL','PROCESS','SUPPLEMENT') NOT NULL COMMENT '合同类型',
  `parent_id`           BIGINT         DEFAULT NULL COMMENT '补料合同的父合同',
  `factory_id`          BIGINT         NOT NULL,
  -- 可空：公司挂卡 / 销样面料这类采购本来就没有订单（2026-08-11 King 反馈 #75）。
  -- 加工合同与补料合同仍在服务层强制要求订单，放开的只是材料合同。
  `order_id`            BIGINT         NULL,
  `total_amount`        DECIMAL(15,4)  NOT NULL COMMENT '合同总金额',
  `currency`            VARCHAR(5)     NOT NULL DEFAULT 'CNY',
  `deposit_ratio`       DECIMAL(5,2)   NOT NULL DEFAULT 30.00 COMMENT '定金比例%',
  `mid_ratio`           DECIMAL(5,2)   NOT NULL DEFAULT 40.00 COMMENT '中期款比例%',
  `final_ratio`         DECIMAL(5,2)   NOT NULL DEFAULT 30.00 COMMENT '尾款比例%',
  `last_ship_date`      DATE           DEFAULT NULL COMMENT '最后发货日',
  `ship_done_at`     DATETIME       DEFAULT NULL COMMENT '供应商宣布发货完成时间(门户C3;开票后闭环到已完成)',
  `stamp_mode`       VARCHAR(10)    DEFAULT NULL COMMENT '盖章方式 ESEAL/PAPER(A3)',
  `stamp_paper_url`  VARCHAR(500)   DEFAULT NULL COMMENT '纸质盖章照片(A3)',
  `ship_to_address`     VARCHAR(200)   DEFAULT NULL COMMENT '收货地址(发货带入)',
  `shipped_qty`         DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '累计已发数量(批次累计)',
  `account_period_days` INT            NOT NULL DEFAULT 90 COMMENT '账期天数(材料90/加工45,发货日+账期=到期日)',
  `due_date`            DATE           DEFAULT NULL COMMENT '账期截止日',
  `sign_place`          VARCHAR(100)   DEFAULT NULL COMMENT '签约地点(默认本司地址)',
  `sign_date`           DATE           DEFAULT NULL COMMENT '签约日期(默认今天)',
  `company_id`          BIGINT         DEFAULT NULL COMMENT '乙方/委托方=本司主体(company_profile)',
  `company_rep`         VARCHAR(50)    DEFAULT NULL COMMENT '乙方/委托方代表(默认登录业务员)',
  `guarantor`           VARCHAR(50)    DEFAULT NULL COMMENT '担保人(丙方,选填)',
  `guarantor_id_photo`  VARCHAR(500)   DEFAULT NULL COMMENT '担保人身份证照片URL(选填)',
  `delivery_deadline`   DATE           DEFAULT NULL COMMENT '交货期限(加工=订单交期-10天/材料=-45天)',
  `style_nos`           VARCHAR(500)   DEFAULT NULL COMMENT '关联款号(多选逗号分隔)',
  `price_includes`      JSON           DEFAULT NULL COMMENT '价格包含项勾选(加工合同,汇入PDF)',
  `vat_rate`            DECIMAL(5,2)   DEFAULT NULL COMMENT '增值税%(加工默认13,含税不另计)',
  `price_other`         VARCHAR(200)   DEFAULT NULL COMMENT '价格包含项·其他说明',
  `terms_json`          JSON           DEFAULT NULL COMMENT '合同条款模板填空(key→条款文本)',
  `portal_status`       ENUM('DRAFT','PUSHED','STAMPED','SHIPPING','RECONCILED','COMPLETED') NOT NULL DEFAULT 'DRAFT',
  `pushed_at`           DATETIME       DEFAULT NULL COMMENT '推送门户时间',
  `stamped_at`          DATETIME       DEFAULT NULL COMMENT '供应商盖章时间',
  `stamped_by_supplier` VARCHAR(100)   DEFAULT NULL COMMENT '盖章供应商账号',
  `snapshot_json`       JSON           DEFAULT NULL COMMENT '盖章时快照数据',
  `revised`             TINYINT        NOT NULL DEFAULT 0 COMMENT '撤销推送后修改重推标记(门户提示合同已更新;盖章后清零)',
  `status`              ENUM('ACTIVE','COMPLETED','CANCELLED') NOT NULL DEFAULT 'ACTIVE',
  `approval_status`     ENUM('NONE','PENDING','APPROVED') NOT NULL DEFAULT 'NONE' COMMENT '金额阈值审批',
  `approved_by`         BIGINT       DEFAULT NULL,
  `approved_at`         DATETIME     DEFAULT NULL,
  `remark`              TEXT           DEFAULT NULL,
  `created_by`          BIGINT         NOT NULL,
  `created_at`          DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`          DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted`             TINYINT        NOT NULL DEFAULT 0,
  KEY `idx_company_id` (`company_id`),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_contract_no` (`contract_no`),
  KEY `idx_factory` (`factory_id`),
  KEY `idx_order` (`order_id`),
  KEY `idx_portal_status` (`portal_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='合同主表';

CREATE TABLE IF NOT EXISTS `contract_material` (
  `id`           BIGINT         NOT NULL AUTO_INCREMENT,
  `contract_id`  BIGINT         NOT NULL,
  `sort_order`   INT            NOT NULL DEFAULT 0,
  `item_name`    VARCHAR(100)   NOT NULL COMMENT '材料名称',
  `spec`         VARCHAR(200)   DEFAULT NULL COMMENT '规格型号',
  `puller`       VARCHAR(50)    DEFAULT NULL COMMENT '拉头(订单带入,合同快照)',
  `zipper_teeth` VARCHAR(50)    DEFAULT NULL COMMENT '拉齿(订单带入,合同快照)',
  `code_band`    VARCHAR(50)    DEFAULT NULL COMMENT '码带(订单带入,合同快照)',
  `unit`         VARCHAR(20)    DEFAULT NULL COMMENT '单位',
  `unit_price`   DECIMAL(15,4)  NOT NULL COMMENT '单价',
  `qty`          DECIMAL(15,4)  NOT NULL COMMENT '数量',
  `amount`       DECIMAL(15,4)  NOT NULL COMMENT '金额=单价×数量',
  `qty_source`   VARCHAR(20)    DEFAULT NULL COMMENT '数量来源:采购量含损耗/大货数',
  `color`        VARCHAR(200)    DEFAULT NULL COMMENT '颜色(分色行)',
  `size`         VARCHAR(30)    DEFAULT NULL COMMENT '尺码/码(分码行)',
  `style_no`     VARCHAR(50)    DEFAULT NULL COMMENT '款号(多款号同表随行标注)',
  `delivery_date` DATE          DEFAULT NULL COMMENT '行交货期限(材料默认=款交期-45天)',
  `photo_url`    VARCHAR(500)   DEFAULT NULL COMMENT '材料照片URL',
  `remark`       VARCHAR(200)   DEFAULT NULL,
  `order_material_id` BIGINT    DEFAULT NULL COMMENT '来源订单材料行ID(订单编辑页标记「已生成合同」用;手工建的合同为NULL)',
  PRIMARY KEY (`id`),
  KEY `idx_contract` (`contract_id`),
  KEY `idx_order_material` (`order_material_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='合同材料明细（盖章前可改，盖章后冻结）';

CREATE TABLE IF NOT EXISTS `contract_shipment` (
  `id`                 BIGINT         NOT NULL AUTO_INCREMENT,
  `contract_id`        BIGINT         NOT NULL,
  `ship_no`            VARCHAR(30)    DEFAULT NULL COMMENT '发货单号 FH-款号-序号',
  `qty`                DECIMAL(15,4)  NOT NULL COMMENT '本批发货数量',
  `snapshot_unit_price` DECIMAL(15,4) DEFAULT NULL COMMENT '逐批锁定单价(发货当时合同单价快照)',
  `amount`             DECIMAL(15,4)  DEFAULT NULL COMMENT '本批金额',
  `ship_date`          DATE           DEFAULT NULL,
  `operator`           VARCHAR(50)    DEFAULT NULL COMMENT '发货供应商账号',
  `approval_status`    ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING' COMMENT '发货业务审批(门户B2)',
  `approved_by`        BIGINT         DEFAULT NULL,
  `approved_at`        DATETIME       DEFAULT NULL,
  `reconcile_id`       BIGINT         DEFAULT NULL COMMENT '被哪张对账单占用(防重复对账,删单释放)',
  `express_company`    VARCHAR(50)    DEFAULT NULL COMMENT '快递公司',
  `express_no`         VARCHAR(50)    DEFAULT NULL COMMENT '快递单号',
  `attach_url`         VARCHAR(500)   DEFAULT NULL COMMENT '附件(装箱单/货物照片)',
  `ship_address`   VARCHAR(255)  DEFAULT NULL COMMENT '本批收货地址(门户发货可临时改,P3#31)',
  `merge_no`       VARCHAR(30)   DEFAULT NULL COMMENT '合并发货组号(跨合同合并,P3#29)',
  `created_at`         DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_contract` (`contract_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='合同发货批次（逐批锁价）';

CREATE TABLE IF NOT EXISTS `contract_shipment_item` (
  `id`           BIGINT        NOT NULL AUTO_INCREMENT,
  `shipment_id`  BIGINT        NOT NULL,
  `material_id`  BIGINT        DEFAULT NULL COMMENT '合同材料行',
  `item_name`    VARCHAR(100)  DEFAULT NULL COMMENT '品名快照',
  `qty`          DECIMAL(15,4) NOT NULL COMMENT '本行实发数',
  `unit_price`   DECIMAL(15,4) DEFAULT NULL COMMENT '行单价快照',
  `amount`       DECIMAL(15,4) DEFAULT NULL COMMENT '行金额=单价×实发数',
  `created_at`   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_shipment` (`shipment_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发货批次物料行(逐物料行实发数,P3#30)';

CREATE TABLE IF NOT EXISTS `contract_portal_log` (
  `id`           BIGINT        NOT NULL AUTO_INCREMENT,
  `contract_id`  BIGINT        NOT NULL,
  `action`       VARCHAR(50)   NOT NULL COMMENT 'PUSH/STAMP/SHIP/RECONCILE/INVOICE',
  `operator`     VARCHAR(100)  NOT NULL COMMENT '操作人（账号）',
  `operator_type` ENUM('INTERNAL','SUPPLIER') NOT NULL DEFAULT 'INTERNAL',
  `remark`       TEXT          DEFAULT NULL,
  `created_at`   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_contract` (`contract_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='合同门户操作日志';

CREATE TABLE IF NOT EXISTS `reconciliation` (
  `id`               BIGINT         NOT NULL AUTO_INCREMENT,
  `reconcile_no`     VARCHAR(30)    NOT NULL COMMENT 'DZ-YYYYMMDD-001 或 DZ-NC-YYYYMMDD-001',
  `type`             ENUM('CONTRACT','NO_CONTRACT','LABOR') NOT NULL DEFAULT 'CONTRACT',
  `sub_type`         VARCHAR(20)    DEFAULT NULL COMMENT '无合同子类型:EXPENSE/CASH_NO_INVOICE/PREPAY',
  `contract_id`      BIGINT         DEFAULT NULL COMMENT '有合同时关联',
  `style_no`         VARCHAR(200)   DEFAULT NULL COMMENT '款号(合同→订单带出,供检索;工时对账为「款A 等N款」)',
  `factory_id`       BIGINT         DEFAULT NULL COMMENT '供应商对账=加工厂/供应商;工时对账为空',
  `patternmaker_id`  BIGINT         DEFAULT NULL COMMENT '工时对账受款方版师',
  `patternmaker_name` VARCHAR(50)   DEFAULT NULL,
  `currency`         VARCHAR(10)    NOT NULL DEFAULT 'CNY' COMMENT '工时单价币种,默认CNY',
  `period`           VARCHAR(20)    DEFAULT NULL COMMENT '归属账期(按月合并如2026-07)',
  `total_amount`     DECIMAL(15,4)  NOT NULL COMMENT '对账金额',
  `tax_rate`         DECIMAL(5,2)   DEFAULT NULL COMMENT '税率%',
  `tax_amount`       DECIMAL(15,4)  DEFAULT NULL COMMENT '税额',
  `invoice_no`       VARCHAR(100)   DEFAULT NULL COMMENT '发票号',
  `invoice_amount`   DECIMAL(15,4)  DEFAULT NULL COMMENT '发票金额',
  `invoice_diff`     DECIMAL(15,4)  DEFAULT NULL COMMENT '发票与对账差额',
  `invoice_url`      TEXT           DEFAULT NULL COMMENT '发票原件地址，多份以逗号分隔',
  `invoice_date`     DATE           DEFAULT NULL COMMENT '原件所列开票日期',
  `invoice_group`    VARCHAR(30)    DEFAULT NULL COMMENT '合并开票组号(供应商一张发票开了多张合同的对账单;同组可共用发票号,2026-10 #135)',
  `has_invoice`      TINYINT        NOT NULL DEFAULT 0 COMMENT '1=有票 0=无票',
  `status`           ENUM('DRAFT','PENDING','REVIEWED','CONFIRMED','PAID') NOT NULL DEFAULT 'DRAFT' COMMENT 'PENDING=待业务复核 REVIEWED=待主管审批(#178 两级)',
  `reviewed_by`      BIGINT         DEFAULT NULL COMMENT '业务复核人(#178)',
  `reviewed_at`      DATETIME       DEFAULT NULL COMMENT '业务复核时间(#178)',
  `confirmed_by`     BIGINT         DEFAULT NULL COMMENT '主管审批人(#178)',
  `confirmed_at`     DATETIME       DEFAULT NULL,
  `review_remark`    VARCHAR(500)   DEFAULT NULL COMMENT '主管复核批注/整单退回原因',
  `business_remark`  VARCHAR(500)   DEFAULT NULL COMMENT '业务复核备注(复核时说明超发/差量等原因,供主管审批查看)',
  `over_reason`   VARCHAR(200)  DEFAULT NULL COMMENT '超发放行原因(对账确认时业务填,P2#28)',
  `description`      TEXT           DEFAULT NULL COMMENT '无合同费用说明',
  `created_by`       BIGINT         NOT NULL,
  `created_at`       DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted`          TINYINT        NOT NULL DEFAULT 0,
  `company_id` BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类',
  `invoice_parts`    JSON           NULL COMMENT '同一对账单分开的每张发票及其原件',
  KEY `idx_company_id` (`company_id`),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_reconcile_no` (`reconcile_no`),
  -- 发票号原为唯一键；2026-10 #135 合并开票（一张发票对多张合同）后改普通索引，
  -- 查重改在程序里加锁做：同一发票号只能属于一个合并开票组（或一张对账单）
  KEY `idx_invoice_no` (`invoice_no`),
  KEY `idx_invoice_group` (`invoice_group`),
  KEY `idx_contract` (`contract_id`),
  KEY `idx_factory` (`factory_id`),
  KEY `idx_style_no` (`style_no`),
  KEY `idx_patternmaker` (`patternmaker_id`),
  KEY `idx_status` (`status`,`deleted`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='对账单';

CREATE TABLE IF NOT EXISTS `purchase_invoice_number` (
  `invoice_no`   VARCHAR(100) NOT NULL COMMENT '采购发票号，用于登记时逐号加锁',
  `reconcile_id` BIGINT       DEFAULT NULL COMMENT '分开多票时该票所属的对账单',
  PRIMARY KEY (`invoice_no`),
  KEY `idx_reconcile_id` (`reconcile_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='采购发票号码登记';

CREATE TABLE IF NOT EXISTS `reconciliation_shipment` (
  `id`                 BIGINT         NOT NULL AUTO_INCREMENT,
  `reconcile_id`       BIGINT         NOT NULL,
  `shipment_id`        BIGINT         NOT NULL COMMENT '关联出货记录',
  `contract_id`        BIGINT         DEFAULT NULL COMMENT '一单多合同:本批次来源合同',
  `style_no`           VARCHAR(60)    DEFAULT NULL COMMENT '一单多合同:本批次款号',
  `item_name`          VARCHAR(100)   NOT NULL COMMENT '材料名（快照）',
  `snapshot_unit_price` DECIMAL(15,4) NOT NULL COMMENT '盖章时快照单价',
  `qty`                DECIMAL(15,4)  NOT NULL,
  `amount`             DECIMAL(15,4)  NOT NULL,
  `remark`             VARCHAR(200)   DEFAULT NULL COMMENT '逐批批注',
  PRIMARY KEY (`id`),
  KEY `idx_reconcile` (`reconcile_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='对账单发货明细（含快照单价）';

CREATE TABLE IF NOT EXISTS `reconciliation_expense_item` (
  `id`           BIGINT        NOT NULL AUTO_INCREMENT,
  `reconcile_id` BIGINT        NOT NULL,
  `expense_name` VARCHAR(200)  NOT NULL COMMENT '费用项目/事由',
  `qty` DECIMAL(15,4) DEFAULT NULL COMMENT '原始费用凭据数量',
  `unit_price` DECIMAL(15,4) DEFAULT NULL COMMENT '原始费用凭据单价',
  `amount`       DECIMAL(15,4) NOT NULL,
  `style_no`     VARCHAR(60)   DEFAULT NULL COMMENT '相关款号(可空)',
  `attach_url`   VARCHAR(500)  DEFAULT NULL COMMENT '附件(收据/无票说明)',
  PRIMARY KEY (`id`),
  KEY `idx_reconcile` (`reconcile_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='无合同空白对账单·费用明细';

CREATE TABLE IF NOT EXISTS `reconciliation_labor_item` (
  `id`               BIGINT         NOT NULL AUTO_INCREMENT,
  `reconcile_id`     BIGINT         NOT NULL,
  `sample_id`        BIGINT         NOT NULL COMMENT '关联样衣',
  `sample_no`        VARCHAR(30)    DEFAULT NULL,
  `style_no`         VARCHAR(100)   DEFAULT NULL COMMENT '客户款号',
  `piece_count`      INT            DEFAULT NULL COMMENT '件数(快照)',
  `labor_unit_price` DECIMAL(12,2)  DEFAULT NULL COMMENT '工时单价(快照)',
  `labor_amount`     DECIMAL(14,2)  DEFAULT NULL COMMENT '工时金额(快照)',
  PRIMARY KEY (`id`),
  KEY `idx_reconcile` (`reconcile_id`),
  KEY `idx_sample` (`sample_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='工时对账明细（多款合并·样衣工时快照）';

CREATE TABLE IF NOT EXISTS `prepayment` (
  `id`             BIGINT        NOT NULL AUTO_INCREMENT,
  `factory_id`     BIGINT        NOT NULL,
  `contract_id`    BIGINT        DEFAULT NULL,
  `amount`         DECIMAL(15,4) NOT NULL COMMENT '预付款金额',
  `used_amount`    DECIMAL(15,4) NOT NULL DEFAULT 0 COMMENT '已冲抵金额',
  `balance`        DECIMAL(15,4) NOT NULL COMMENT '余额（冗余字段）',
  `pay_date`       DATE          NOT NULL,
  `remark`         TEXT          DEFAULT NULL,
  `allocated_by`   BIGINT        DEFAULT NULL COMMENT '合同分摊经办人',
  `allocated_at`   DATETIME      DEFAULT NULL COMMENT '合同分摊登记时间',
  `allocation_note` VARCHAR(255) DEFAULT NULL COMMENT '历史合同分摊核实依据',
  `created_by`     BIGINT        NOT NULL,
  `style_no`  VARCHAR(60) DEFAULT NULL COMMENT '相关款号(预付登记归集,P3#40)',
  `slip_url`  VARCHAR(500) DEFAULT NULL COMMENT '银行水单(2026-09-11 #134 预付也是真实付款,要留凭证)',
  `bank_serial_no` VARCHAR(100) DEFAULT NULL COMMENT '银行水单流水号(OCR预填,人工可改)',
  `statement_url` VARCHAR(1000) DEFAULT NULL COMMENT '对账单附件(2026-09-20 #145 供应商对账单,图片/PDF/Excel,逗号分隔多份)',
  `invoice_no`    VARCHAR(100)  DEFAULT NULL COMMENT '发票号(2026-10-19 #170 预付款的发票,只存凭证不查重)',
  `invoice_url`   VARCHAR(1000) DEFAULT NULL COMMENT '发票附件(2026-10-19 #170 图片/PDF,逗号分隔多份)',
  `created_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `company_id` BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类',
  KEY `idx_company_id` (`company_id`),
  PRIMARY KEY (`id`),
  KEY `idx_factory` (`factory_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='预付款';

CREATE TABLE IF NOT EXISTS `prepayment_slip_revision` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `prepayment_id` BIGINT NOT NULL,
  `slip_key` VARCHAR(50) NOT NULL,
  `revision` INT NOT NULL,
  `slip_url` VARCHAR(500) NOT NULL,
  `receipt_total` DECIMAL(15,4) DEFAULT NULL,
  `allocated_amount` DECIMAL(15,4) DEFAULT NULL,
  `remark` VARCHAR(255) DEFAULT NULL,
  `changed_by` BIGINT DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_prepay_slip_revision` (`prepayment_id`,`slip_key`,`revision`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='预付款水单及修订记录';

CREATE TABLE IF NOT EXISTS `prepayment_contract` (
  `id`             BIGINT   NOT NULL AUTO_INCREMENT,
  `prepayment_id`  BIGINT   NOT NULL,
  `contract_id`    BIGINT   NOT NULL,
  `allocated_amount` DECIMAL(15,4) DEFAULT NULL COMMENT '本笔预付归属合同的金额',
  `created_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_prepay_contract` (`prepayment_id`,`contract_id`),
  KEY `idx_contract` (`contract_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='预付款涉及的合同';

CREATE TABLE IF NOT EXISTS `payment_request` (
  `id`                BIGINT         NOT NULL AUTO_INCREMENT,
  `pr_no`             VARCHAR(30)    NOT NULL COMMENT 'PR-YYYYMMDD-001 或 PR-NC-YYYYMMDD-001',
  `type`              ENUM('CONTRACT','NO_CONTRACT') NOT NULL DEFAULT 'CONTRACT',
  `reconcile_id`      BIGINT         DEFAULT NULL COMMENT '有合同时关联对账单',
  `contract_id`       BIGINT         DEFAULT NULL COMMENT '直接选择的付款合同',
  `factory_id`        BIGINT         NOT NULL,
  `amount`            DECIMAL(15,4)  NOT NULL COMMENT '申请付款金额',
  `prepay_offset`     DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '预付款冲抵金额',
  `actual_pay`        DECIMAL(15,4)  DEFAULT NULL COMMENT '实付金额=amount-prepay_offset',
  `account_period_days` INT          DEFAULT NULL COMMENT '结算账期(合同带入,可人工改)',
  `due_date`           DATE           DEFAULT NULL COMMENT '到期日=出货日+账期(逾期高亮)',
  `paid_total`         DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '已付总额(分批付款累计)',
  `slip_url`          VARCHAR(500)   DEFAULT NULL COMMENT '水单文件路径',
  `bank_serial_no`    VARCHAR(100)   DEFAULT NULL COMMENT '银行水单流水号(OCR预填,人工可改)',
  `invoice_no`      VARCHAR(100)  DEFAULT NULL COMMENT '发票号(非合同付款自行登记,#92)',
  `invoice_url`     VARCHAR(500)  DEFAULT NULL COMMENT '发票附件(非合同付款自行上传;合同付款的发票在对账单上,#92)',
  `bank_name`       VARCHAR(100)  DEFAULT NULL COMMENT '收款银行(无合同付款,P3#40)',
  `bank_account`    VARCHAR(50)   DEFAULT NULL COMMENT '收款账号',
  `related_style_no` VARCHAR(200) DEFAULT NULL COMMENT '相关款号(结算按款号归集;宽度须>=reconciliation.style_no的200,否则带入时截断)',
  `paid_by`           BIGINT         DEFAULT NULL COMMENT '标记付款操作人',
  `slip_uploaded_at`  DATETIME       DEFAULT NULL,
  `approval_status`   ENUM('DRAFT','PENDING','APPROVED','REJECTED','PAID','VOIDED') NOT NULL DEFAULT 'DRAFT',
  `voided_by` BIGINT DEFAULT NULL,
  `voided_at` DATETIME DEFAULT NULL,
  `void_reason` VARCHAR(300) DEFAULT NULL,
  `submitted_by`      BIGINT         DEFAULT NULL,
  `submitted_at`      DATETIME       DEFAULT NULL,
  `approved_by`       BIGINT         DEFAULT NULL,
  `approved_at`       DATETIME       DEFAULT NULL,
  `reject_reason`     TEXT           DEFAULT NULL,
  `description`       TEXT           DEFAULT NULL COMMENT '无合同费用说明',
  `pending_line_count` INT          NOT NULL DEFAULT 0 COMMENT '待审批明细行数(首次提交=全部行;批准后追加的行另计;>0 进待审批台,2026-10 #157)',
  `closed_at`         DATETIME       DEFAULT NULL COMMENT '结束本单时间(结束后不能再追加明细行,#157)',
  `closed_by`         BIGINT         DEFAULT NULL COMMENT '结束本单操作人',
  `created_by`        BIGINT         NOT NULL,
  `created_at`        DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`        DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted`           TINYINT        NOT NULL DEFAULT 0,
  `company_id` BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类',
  KEY `idx_company_id` (`company_id`),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_pr_no` (`pr_no`),
  KEY `idx_reconcile` (`reconcile_id`),
  KEY `idx_pr_contract` (`contract_id`),
  KEY `idx_factory` (`factory_id`),
  KEY `idx_approval_status` (`approval_status`,`deleted`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='付款申请';

CREATE TABLE IF NOT EXISTS `payment_offset` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `pr_id` BIGINT NOT NULL,
  `prepayment_id` BIGINT NOT NULL,
  `contract_id` BIGINT DEFAULT NULL,
  `mode` VARCHAR(12) NOT NULL DEFAULT 'MANUAL',
  `company_id` BIGINT NOT NULL,
  `factory_id` BIGINT NOT NULL,
  `amount` DECIMAL(15,4) NOT NULL,
  `created_by` BIGINT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `reversed_by` BIGINT DEFAULT NULL,
  `reversed_at` DATETIME DEFAULT NULL,
  `reason` VARCHAR(300) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_offset_pr` (`pr_id`,`reversed_at`),
  KEY `idx_offset_source` (`prepayment_id`,`reversed_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='每笔预付款冲抵来源及撤销记录';

CREATE TABLE IF NOT EXISTS `payment_record` (
  `id`         BIGINT        NOT NULL AUTO_INCREMENT,
  `pr_id`      BIGINT        NOT NULL COMMENT '所属付款申请',
  `pay_method` ENUM('BANK','ACCEPTANCE','OTHER') NOT NULL DEFAULT 'BANK' COMMENT '付款方式:银行转账/承兑汇票/其他',
  `pay_date`   DATE          NOT NULL,
  `amount`     DECIMAL(15,4) NOT NULL COMMENT '本次付款金额',
  `slip_url`   VARCHAR(500)  DEFAULT NULL COMMENT '付款凭证(水单)',
  `bank_serial_no` VARCHAR(100) DEFAULT NULL COMMENT '银行水单流水号(OCR预填)',
  `remark`     VARCHAR(200)  DEFAULT NULL,
  `created_by` BIGINT        NOT NULL,
  `created_at` DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_pr` (`pr_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='分批付款记录(v1.1:多次付款累计已付/未付,余额0转已付清)';

CREATE TABLE IF NOT EXISTS `payment_request_line` (
  `id`                   BIGINT        NOT NULL AUTO_INCREMENT,
  `pr_id`                BIGINT        NOT NULL COMMENT '所属付款申请',
  `line_no`              INT           NOT NULL DEFAULT 1 COMMENT '行号(显示顺序)',
  `line_type`            VARCHAR(20)   NOT NULL DEFAULT 'EXPENSE' COMMENT 'EXPENSE 费用行 / RECONCILE 对账单行 / CONTRACT 合同货款(未挂对账单)',
  `reconcile_id`         BIGINT        DEFAULT NULL COMMENT '对账单行关联的对账单',
  `expense_name`         VARCHAR(200)  DEFAULT NULL COMMENT '费用名称(如 国际快递费)',
  `period`               VARCHAR(20)   DEFAULT NULL COMMENT '费用所属月份(如 2026-07)',
  `style_no`             VARCHAR(200)  DEFAULT NULL COMMENT '相关款号',
  `amount`               DECIMAL(15,4) NOT NULL COMMENT '本行金额',
  `invoice_no`           VARCHAR(100)  DEFAULT NULL COMMENT '本行发票号(一行一票;同一张票可挂本单多行,不能挂到别的申请)',
  `invoice_url`          VARCHAR(500)  DEFAULT NULL COMMENT '本行发票附件,多份逗号分隔',
  `remark`               VARCHAR(255)  DEFAULT NULL,
  `line_status`          ENUM('DRAFT','PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'DRAFT' COMMENT '行审批状态',
  `reject_reason`        VARCHAR(500)  DEFAULT NULL,
  `added_after_approval` TINYINT       NOT NULL DEFAULT 0 COMMENT '1=批准后追加的行(单独审批)',
  `created_by`           BIGINT        NOT NULL,
  `approved_by`          BIGINT        DEFAULT NULL,
  `approved_at`          DATETIME      DEFAULT NULL,
  `deleted`              TINYINT       NOT NULL DEFAULT 0,
  `created_at`           DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`           DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_pr` (`pr_id`,`deleted`),
  KEY `idx_invoice_no` (`invoice_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='付款申请明细行';

CREATE TABLE IF NOT EXISTS `settlement` (
  `id`                   BIGINT         NOT NULL AUTO_INCREMENT,
  `settlement_no`        VARCHAR(30)    NOT NULL COMMENT '结算单号 JS-YYYYMMDD-001',
  `order_id`             BIGINT         NOT NULL,
  `style_no`             VARCHAR(60)    DEFAULT NULL COMMENT '款号(核算口径,来自订单)',
  `style_name`           VARCHAR(200)   DEFAULT NULL COMMENT '品名(建单时从订单带出,P2#26)',
  `order_qty`            INT            NOT NULL DEFAULT 0 COMMENT '订单数量(与出货件数对照,P2#26)',
  `shipped_qty`          INT            NOT NULL DEFAULT 0 COMMENT '出货件数(汇总自 order_shipment)',
  `shipment_ids`         VARCHAR(255)   DEFAULT NULL COMMENT '圈定的出货批ID(逗号分隔;空=全量累计,Q18分批结算)',
  `currency`             VARCHAR(5)     NOT NULL DEFAULT 'CNY',
  `exchange_rate`        DECIMAL(10,4)  DEFAULT NULL COMMENT '结算汇率',
  `status`               ENUM('DRAFT','CONFIRMED') NOT NULL DEFAULT 'DRAFT',
  `cost_sheet_edits`      JSON DEFAULT NULL COMMENT '结算成本表人工核对数据及版本',
  `material_estimates`   JSON DEFAULT NULL COMMENT '按订单用料保存的财务预计金额和依据',
  `material_snapshot`    JSON DEFAULT NULL COMMENT '确认结算时的逐项成本试算快照',
  `goods_amount_tax`     DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '总货款(含税)',
  `goods_amount_extax`   DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '总货款(不含税)=含税÷1.13(无票行按含税全额)',
  `cost_per_unit_tax`    DECIMAL(15,4)  DEFAULT NULL COMMENT '成本单价(含税)=总货款含税÷出货件数',
  `cost_per_unit_extax`  DECIMAL(15,4)  DEFAULT NULL COMMENT '成本单价(不含税)',
  `invoice_amount_usd`   DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '发票金额(USD)',
  `receipt_usd`          DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '实际收汇金额(USD)',
  `usd_unit_price`       DECIMAL(15,4)  DEFAULT NULL COMMENT '美金单价=发票金额÷出货件数',
  `freight_fee`          DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '运杂费(进净利扣减)',
  `express_fee`          DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '快邮费(国际+国内)',
  `sample_fee`           DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '打样费',
  `other_fee`            DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '其它费用',
  `settle_amount`        DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '结算金额(RMB)=实际收汇×结算汇率',
  `finance_fee`          DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '财务及管理费=结算金额×7%',
  `gross_profit`         DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '毛利=结算金额−总货款不含税',
  `gross_margin`         DECIMAL(8,2)   DEFAULT NULL COMMENT '毛利率%',
  `breakeven_rate_tax`   DECIMAL(10,4)  DEFAULT NULL COMMENT '保本汇率(含税)=成本单价含税÷美金单价',
  `breakeven_rate_extax` DECIMAL(10,4)  DEFAULT NULL COMMENT '保本汇率(不含税)',
  `unpaid_goods_tax`     DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '已确认未付对账金额(含税)——不计入总货款,灰显「未付·不计入」',
  `unpaid_count`         INT            NOT NULL DEFAULT 0 COMMENT '已确认未付对账笔数',
  `profit_ready`         TINYINT        NOT NULL DEFAULT 0 COMMENT '1=收汇与汇率齐备,毛利/净利可信(缺值不出误导性负毛利)',
  `needs_recalc`         TINYINT        NOT NULL DEFAULT 0 COMMENT '1=已确认后上游变更,待重算(软锁提示,P2#22)',
  `tax_refund`           DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '出口退税(可退税不含税采购额×退税率,自动测算)',
  `refund_estimate` DECIMAL(15,4) DEFAULT NULL COMMENT '首次实际到账前的预估，历史未留存为空',
  `final_profit` DECIMAL(15,4) DEFAULT NULL COMMENT '财务核定含实到退税净利',
  `profit_reviewed_by` BIGINT DEFAULT NULL,
  `profit_reviewed_at` DATETIME DEFAULT NULL,
  `refund_status`        VARCHAR(20)    NOT NULL DEFAULT 'ESTIMATED' COMMENT '退税状态:ESTIMATED预估/RECEIVED到账',
  `customer_name`        VARCHAR(100)   DEFAULT NULL COMMENT '中间商客户(利润按客户维度汇总)',
  `net_profit`           DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '净利(含退税)=净利+退税',
  `net_profit_ex_refund` DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '净利(不含退税)=毛利−期间费用−财务费7%',
  `revenue`              DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '兼容列=结算金额',
  `total_cost`           DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '兼容列=总货款含税',
  `cost_per_unit`        DECIMAL(15,4)  DEFAULT NULL COMMENT '兼容列=不含税成本单价',
  `description`          VARCHAR(255)   DEFAULT NULL,
  `created_by`           BIGINT         DEFAULT NULL,
  `confirmed_at`         DATETIME       DEFAULT NULL,
  `deleted`              TINYINT        NOT NULL DEFAULT 0,
  `created_at`           DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`           DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `company_id` BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类',
  `settlement_scope` VARCHAR(20) NOT NULL DEFAULT 'SINGLE' COMMENT '结算范围：SINGLE单主体 / CROSS_COMPANY跨公司合并',
  `cost_company_id` BIGINT DEFAULT NULL COMMENT '跨公司合并结算的成本主体(company_profile.id)',
  `cross_options` JSON DEFAULT NULL COMMENT '跨公司补选合同、往来确认及逐笔折算依据',
  KEY `idx_company_id` (`company_id`),
  KEY `idx_cost_company_id` (`cost_company_id`),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_settlement_no` (`settlement_no`),
  KEY `idx_order` (`order_id`),
  KEY `idx_status` (`status`,`deleted`),
  KEY `idx_style_no` (`style_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='结算清单';

CREATE TABLE IF NOT EXISTS `settlement_refund_entry` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `settlement_id` BIGINT NOT NULL,
  `request_key` VARCHAR(64) NOT NULL,
  `mode` VARCHAR(12) NOT NULL,
  `amount` DECIMAL(15,4) NOT NULL,
  `received_date` DATE NOT NULL,
  `bank_ref` VARCHAR(100) DEFAULT NULL,
  `proof_url` VARCHAR(500) DEFAULT NULL,
  `complete` TINYINT NOT NULL DEFAULT 0,
  `created_by` BIGINT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_refund_request` (`settlement_id`,`request_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='退税实到和历史凭证补挂';

CREATE TABLE IF NOT EXISTS `invoice_check_document` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `invoice_id` BIGINT NOT NULL,
  `kind` VARCHAR(32) NOT NULL,
  `file_url` VARCHAR(512) NOT NULL,
  `original_name` VARCHAR(255) NOT NULL,
  `created_by` BIGINT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_check_invoice` (`invoice_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='经办人按票归档的原件';

CREATE TABLE IF NOT EXISTS `settlement_cost` (
  `id`              BIGINT         NOT NULL AUTO_INCREMENT,
  `settlement_id`   BIGINT         NOT NULL,
  `cost_name`       VARCHAR(100)   NOT NULL COMMENT '成本项名称',
  `amount`          DECIMAL(15,4)  NOT NULL COMMENT '金额',
  `has_invoice`     TINYINT        NOT NULL DEFAULT 1 COMMENT '1=有票 0=无票',
  `tax_rate`        DECIMAL(5,2)   NOT NULL DEFAULT 13 COMMENT '该行税率%(有票按此换不含税)',
  `reconcile_no`    VARCHAR(30)    DEFAULT NULL COMMENT '来源对账单号(AUTO行)',
  `supplier_name`   VARCHAR(100)   DEFAULT NULL COMMENT '供应商(AUTO行)',
  `pay_status`      VARCHAR(20)    DEFAULT NULL COMMENT '付款状态 PAID=已付 CONFIRMED=已确认未付',
  `qty`             DECIMAL(15,4)  DEFAULT NULL COMMENT '实发数(对账批次合计,P2#26)',
  `unit_price`      DECIMAL(15,4)  DEFAULT NULL COMMENT '加权单价=金额/实发数(P2#26)',
  `source`          VARCHAR(10)    NOT NULL DEFAULT 'MANUAL' COMMENT 'AUTO=对账汇总快照 MANUAL=手工行',
  `included`        TINYINT        NOT NULL DEFAULT 1 COMMENT '1=计入总货款 0=未付不计入(灰显)',
  `created_at`      DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_settlement` (`settlement_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='结算成本明细';

CREATE TABLE IF NOT EXISTS `settlement_receipt` (
  `id`             BIGINT        NOT NULL AUTO_INCREMENT,
  `settlement_id`  BIGINT        NOT NULL,
  `amount`         DECIMAL(15,4) NOT NULL COMMENT '收款金额',
  `receipt_date`   DATE          NOT NULL COMMENT '收款日期',
  `exchange_rate`  DECIMAL(10,4) DEFAULT NULL COMMENT '该笔收汇汇率(银行水单带入,逐笔×汇率)',
  `slip_url`       VARCHAR(500)  DEFAULT NULL COMMENT '银行水单',
  `source`         VARCHAR(10)   NOT NULL DEFAULT 'MANUAL' COMMENT 'MANUAL=手录 INVOICE=从出口发票分摊同步(Q12)',
  `invoice_no`     VARCHAR(50)   DEFAULT NULL COMMENT '来源出口发票号(INVOICE行)',
  `source_receipt_id` BIGINT DEFAULT NULL COMMENT '明确选择的出口收汇记录',
  UNIQUE KEY `uk_settle_source_receipt` (`settlement_id`,`source_receipt_id`),
  `remark`         VARCHAR(255)  DEFAULT NULL,
  `created_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_settlement` (`settlement_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='结算收汇记录';

CREATE TABLE IF NOT EXISTS `company_file_transfer` (
  `relative_path` VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `revision` BIGINT NOT NULL,
  PRIMARY KEY (`relative_path`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发票附件更正主体时撤销旧访问签名';

CREATE TABLE IF NOT EXISTS `export_invoice` (
  `id`             BIGINT        NOT NULL AUTO_INCREMENT,
  `invoice_no`     VARCHAR(50)   NOT NULL COMMENT '出口发票号',
  `source_url`     VARCHAR(512) DEFAULT NULL COMMENT '出口发票原件私有附件',
  `invoice_date`   DATE          DEFAULT NULL,
  `etd`            DATE         DEFAULT NULL COMMENT '预计开船日期',
  `deposit_rate`   DECIMAL(5,2) DEFAULT NULL COMMENT '约定预付款比例(%)',
  `currency`       VARCHAR(5)    NOT NULL DEFAULT 'USD',
  `total_amount`   DECIMAL(15,4) NOT NULL DEFAULT 0 COMMENT '发票总额(=Σ款项行,拼柜一票多款)',
  `customer_name`  VARCHAR(100)  DEFAULT NULL COMMENT '抬头客户',
  `customer_id`    BIGINT        DEFAULT NULL COMMENT '客户（#76 按客户应收；不选时按款项行订单的客户带出）',
  `remark`         VARCHAR(255)  DEFAULT NULL,
  `created_by`     BIGINT        DEFAULT NULL,
  `deleted`        TINYINT       NOT NULL DEFAULT 0,
  `created_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `company_id` BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类',
  KEY `idx_company_id` (`company_id`),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_invoice_no` (`invoice_no`),
  KEY `idx_customer` (`customer_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='出口发票(收入侧留痕,结算Q12)';

CREATE TABLE IF NOT EXISTS `export_tax_declaration` (
  `declaration_no` VARCHAR(21) NOT NULL,
  `company_id` BIGINT NOT NULL,
  `contract_no` VARCHAR(100) NOT NULL,
  `export_date` DATE NOT NULL,
  `source_values` JSON NOT NULL COMMENT '税务原表全部二十一栏',
  `source_file` VARCHAR(255) NOT NULL,
  `file_date` DATE DEFAULT NULL COMMENT '税务下载文件名中的日期',
  `imported_by` BIGINT NOT NULL,
  `imported_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`company_id`,`declaration_no`),
  KEY `idx_tax_company_contract` (`company_id`,`contract_no`),
  KEY `idx_tax_company_date` (`company_id`,`export_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='出口退税报关明细，保留税务商品项号';

CREATE TABLE IF NOT EXISTS `domestic_invoice` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT NOT NULL,
  `invoice_no` VARCHAR(40) NOT NULL,
  `buyer` VARCHAR(200) NOT NULL,
  `buyer_tax_no` VARCHAR(30) DEFAULT NULL,
  `issued_on` DATE NOT NULL,
  `amount` DECIMAL(15,2) NOT NULL,
  `remark` VARCHAR(500) DEFAULT NULL,
  `created_by` BIGINT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_domestic_no` (`company_id`,`invoice_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='内销开票登记（按销方归属，人民币）';

CREATE TABLE IF NOT EXISTS `domestic_invoice_order` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `invoice_id` BIGINT NOT NULL,
  `order_id` BIGINT NOT NULL,
  `linked_by` BIGINT NOT NULL,
  `linked_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_domestic_link` (`invoice_id`,`order_id`),
  KEY `idx_domestic_order` (`order_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='内销凭证关联的本公司出口订单';

CREATE TABLE IF NOT EXISTS `domestic_receipt` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `company_id` BIGINT NOT NULL,
  `invoice_id` BIGINT NOT NULL,
  `bank_ref` VARCHAR(100) NOT NULL,
  `amount` DECIMAL(15,2) NOT NULL,
  `received_on` DATE NOT NULL,
  `export_invoice_id` BIGINT NULL COMMENT '财务指定的出口应收',
  `offset_usd` DECIMAL(15,2) NULL COMMENT '实收当笔人工抵减美元，不是收汇',
  `order_allocations` JSON NULL COMMENT '按订单分配的实收人民币和抵减美元',
  `created_by` BIGINT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `voided_by` BIGINT DEFAULT NULL,
  `voided_at` DATETIME DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_domestic_offset` (`company_id`,`export_invoice_id`,`voided_at`),
  KEY `idx_domestic_receipt` (`invoice_id`,`bank_ref`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='人民币内销收款，不改出口收汇记录';

CREATE TABLE IF NOT EXISTS `export_invoice_item` (
  `id`          BIGINT        NOT NULL AUTO_INCREMENT,
  `invoice_id`  BIGINT        NOT NULL,
  `order_id`    BIGINT        DEFAULT NULL COMMENT '关联订单(结算按订单拉收汇)',
  `style_no`    VARCHAR(60)   DEFAULT NULL COMMENT '款号',
  `po_no`       VARCHAR(100)  DEFAULT NULL COMMENT '本次发票的客户PO号',
  `bds_order_no` VARCHAR(100) DEFAULT NULL COMMENT '本次发票的BDS订单号',
  `quantity`    INT           DEFAULT NULL COMMENT '本票件数',
  `unit_price`  DECIMAL(15,4) DEFAULT NULL COMMENT '客人单价(发票币种)',
  `freight`     DECIMAL(15,4) DEFAULT NULL COMMENT '运费(发票币种)',
  `amount`      DECIMAL(15,4) NOT NULL COMMENT '该款发票金额(拼柜分摊基数,Q3)',
  PRIMARY KEY (`id`),
  KEY `idx_invoice` (`invoice_id`),
  KEY `idx_order` (`order_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='出口发票款项行(一票多款,Q3按金额占比分摊)';

CREATE TABLE IF NOT EXISTS `invoice_receipt` (
  `id`             BIGINT        NOT NULL AUTO_INCREMENT,
  `invoice_id`     BIGINT        NOT NULL,
  `amount`         DECIMAL(15,4) NOT NULL COMMENT '该笔收汇金额(USD)',
  `receipt_type`   VARCHAR(12)   NOT NULL DEFAULT 'GENERAL' COMMENT '收汇类型：普通、预付款、尾款',
  `conversion_amount` DECIMAL(15,4) DEFAULT NULL COMMENT '结汇外币金额',
  `conversion_rate` DECIMAL(10,4) DEFAULT NULL COMMENT '银行结汇汇率',
  `conversion_date` DATE          DEFAULT NULL COMMENT '结汇日期',
  `available_cny`  DECIMAL(15,2) DEFAULT NULL COMMENT '银行实际可用人民币',
  `exchange_rate`  DECIMAL(10,4) DEFAULT NULL COMMENT '该笔汇率(水单)',
  `receipt_date`   DATE          NOT NULL,
  `slip_url`       VARCHAR(500)  DEFAULT NULL COMMENT '银行水单',
  `remark`         VARCHAR(255)  DEFAULT NULL,
  `created_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_invoice` (`invoice_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='出口发票逐笔收汇(多笔多汇率留痕,Q12)';

CREATE TABLE IF NOT EXISTS `invoice_receipt_fee` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `invoice_id` BIGINT NOT NULL,
  `receipt_id` BIGINT NOT NULL,
  `fee_type` VARCHAR(20) NOT NULL,
  `amount` DECIMAL(15,4) NOT NULL,
  `payer` VARCHAR(12) NOT NULL,
  `status` VARCHAR(12) NOT NULL,
  `proof_ref` VARCHAR(100) DEFAULT NULL,
  `revision` INT NOT NULL DEFAULT 1,
  `updated_by` BIGINT NOT NULL,
  `reviewed_at` DATETIME DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_receipt_fee_kind` (`receipt_id`,`fee_type`),
  KEY `idx_fee_invoice` (`invoice_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='出口发票逐笔收汇扣费核实';

CREATE TABLE IF NOT EXISTS `order_revision` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `order_id` BIGINT NOT NULL,
  `company_id` BIGINT DEFAULT NULL,
  `actor_id` BIGINT NOT NULL,
  `state` VARCHAR(16) NOT NULL,
  `details` JSON NOT NULL,
  `reviewer_id` BIGINT DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `reviewed_at` DATETIME DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_order_revision` (`order_id`,`state`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单变更历史与待审批方案';

CREATE TABLE IF NOT EXISTS `contract_revision` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `contract_id` BIGINT NOT NULL,
  `company_id` BIGINT DEFAULT NULL,
  `actor_id` BIGINT NOT NULL,
  `state` VARCHAR(16) NOT NULL,
  `reason` VARCHAR(300) NOT NULL,
  `sync_unreconciled_shipments` TINYINT NOT NULL DEFAULT 1,
  `details` JSON NOT NULL,
  `reviewer_id` BIGINT DEFAULT NULL,
  `review_remark` VARCHAR(300) DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `reviewed_at` DATETIME DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_contract_revision` (`contract_id`,`state`),
  KEY `idx_contract_revision_company` (`company_id`,`state`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='已签合同明细与单价变更记录与审批';

CREATE TABLE IF NOT EXISTS `change_log` (
  `id`           BIGINT       NOT NULL AUTO_INCREMENT,
  `biz_type`     VARCHAR(20)  NOT NULL COMMENT 'QUOTE/ORDER/CONTRACT/SETTLEMENT',
  `biz_id`       BIGINT       NOT NULL,
  `field`        VARCHAR(50)  NOT NULL COMMENT '字段名或事件(RECALC/REOPEN)',
  `old_value`    VARCHAR(500) DEFAULT NULL,
  `new_value`    VARCHAR(500) DEFAULT NULL,
  `operator_id`  BIGINT       DEFAULT NULL,
  `created_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_biz` (`biz_type`,`biz_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='改值留痕(原值X→改为Y,P2#21)';

CREATE TABLE IF NOT EXISTS `sys_config` (
  `id`         BIGINT       NOT NULL AUTO_INCREMENT,
  `cfg_key`    VARCHAR(50)  NOT NULL COMMENT '配置键',
  `cfg_value`  VARCHAR(200) NOT NULL COMMENT '配置值',
  `remark`     VARCHAR(200) DEFAULT NULL,
  `updated_by` BIGINT       DEFAULT NULL,
  `updated_at` DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_cfg_key` (`cfg_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='系统配置';

CREATE TABLE IF NOT EXISTS `customs_doc` (
  `id`           BIGINT        NOT NULL AUTO_INCREMENT,
  `title`        VARCHAR(100)  NOT NULL COMMENT '标题（一般是发票号）',
  `customer_id`  BIGINT        DEFAULT NULL COMMENT '客户（从订单取时带出）',
  `packing_url`  VARCHAR(500)  DEFAULT NULL COMMENT '箱单文件',
  `invoice_url`  VARCHAR(500)  DEFAULT NULL COMMENT '发票文件',
  `loading_url`  VARCHAR(500)  DEFAULT NULL COMMENT '装柜计划文件',
  `total_qty`    INT           NOT NULL DEFAULT 0 COMMENT '件数合计',
  `po_nos`       VARCHAR(500)  DEFAULT NULL COMMENT '涉及的 PO 号（逗号分隔）',
  `snapshot`     JSON          DEFAULT NULL COMMENT '生成时的抬头/装箱参数快照',
  `created_by`   BIGINT        DEFAULT NULL,
  `deleted`      TINYINT       NOT NULL DEFAULT 0,
  `created_at`   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `company_id` BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类',
  KEY `idx_company_id` (`company_id`),
  PRIMARY KEY (`id`),
  KEY `idx_customer` (`customer_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='清关单据存档(#76)';

CREATE TABLE IF NOT EXISTS `customs_doc_order` (
  `id`           BIGINT        NOT NULL AUTO_INCREMENT,
  `doc_id`       BIGINT        NOT NULL,
  `order_id`     BIGINT        NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_doc_order` (`doc_id`,`order_id`),
  KEY `idx_order` (`order_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='清关单据涉及的订单(#76)';

CREATE TABLE IF NOT EXISTS `company_profile` (
  `id`           BIGINT       NOT NULL AUTO_INCREMENT,
  `name`         VARCHAR(100) NOT NULL COMMENT '公司全称(PDF抬头/合同甲方/开票抬头)',
  `short_name`   VARCHAR(50)  DEFAULT NULL,
  `address`      VARCHAR(200) DEFAULT NULL,
  `phone`        VARCHAR(30)  DEFAULT NULL,
  `tax_no`       VARCHAR(30)  DEFAULT NULL COMMENT '税号',
  `bank_name`    VARCHAR(100) DEFAULT NULL,
  `bank_account` VARCHAR(40)  DEFAULT NULL,
  `legal_rep`    VARCHAR(50)  DEFAULT NULL COMMENT '法定代表人',
  `logo_url`     VARCHAR(500) DEFAULT NULL,
  `seal_url`     VARCHAR(500) DEFAULT NULL COMMENT '本司电子章图片(PDF落款自动贴章,A3)',
  `is_default`   TINYINT      NOT NULL DEFAULT 0 COMMENT '1=默认主体',
  `remark`       VARCHAR(200) DEFAULT NULL,
  `deleted`      TINYINT      NOT NULL DEFAULT 0,
  `created_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_default` (`is_default`,`deleted`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='本司主体';

CREATE TABLE IF NOT EXISTS `feedback` (
  `id`         BIGINT       NOT NULL AUTO_INCREMENT,
  `user_id`    BIGINT       NOT NULL COMMENT '提交用户(内部用户ID 或 供应商账号ID,按 user_type 区分)',
  `user_type`  ENUM('INTERNAL','SUPPLIER') NOT NULL DEFAULT 'INTERNAL' COMMENT '提交人来源;两套ID各自独立,不加此列会串号',
  `username`   VARCHAR(50)  DEFAULT NULL COMMENT '提交人(快照)',
  `content`    TEXT         NOT NULL COMMENT '问题描述',
  `images`     TEXT         DEFAULT NULL COMMENT '图片URL(JSON数组)',
  `page_url`   VARCHAR(255) DEFAULT NULL COMMENT '提交页面',
  `status`     ENUM('PENDING','HANDLED') NOT NULL DEFAULT 'PENDING',
  `reply`      VARCHAR(500) DEFAULT NULL COMMENT '处理回复',
  `reply_at`   DATETIME     DEFAULT NULL COMMENT '回复时间',
  `reply_read` TINYINT      NOT NULL DEFAULT 0 COMMENT '提交人是否已读回复(0未读=右下角红点)',
  `deleted`    TINYINT      NOT NULL DEFAULT 0,
  `created_at` DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_status` (`status`,`deleted`),
  KEY `idx_user` (`user_id`,`deleted`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户反馈';

CREATE TABLE IF NOT EXISTS `error_log` (
  `id`          BIGINT        NOT NULL AUTO_INCREMENT,
  `fingerprint` VARCHAR(40)   NOT NULL COMMENT '去重指纹',
  `method`      VARCHAR(10)   NOT NULL,
  `path`        VARCHAR(255)  NOT NULL,
  `status_code` INT           NOT NULL DEFAULT 500,
  `code`        INT           NOT NULL DEFAULT 5000 COMMENT '业务返回码',
  `error_type`  VARCHAR(100)  DEFAULT NULL COMMENT '异常类型',
  `message`     VARCHAR(1000) DEFAULT NULL,
  `stack`       TEXT          DEFAULT NULL COMMENT '堆栈(仅未捕获/500)',
  `req_input`   TEXT          DEFAULT NULL COMMENT '输入上下文(query/params/body脱敏)',
  `resp_output` TEXT          DEFAULT NULL COMMENT '输出(code/msg)',
  `user_id`     BIGINT        DEFAULT NULL,
  `username`    VARCHAR(50)   DEFAULT NULL,
  `ip`          VARCHAR(45)   DEFAULT NULL,
  `count`       INT           NOT NULL DEFAULT 1 COMMENT '同类累计次数',
  `status`      ENUM('OPEN','HANDLED') NOT NULL DEFAULT 'OPEN',
  `first_seen`  DATETIME      NOT NULL,
  `last_seen`   DATETIME      NOT NULL,
  `created_at`  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fingerprint` (`fingerprint`),
  KEY `idx_status` (`status`,`last_seen`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='系统报错记录';

CREATE TABLE IF NOT EXISTS `export_tax_invoice_line` (
  `id`                BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`        BIGINT        NOT NULL,
  `invoice_no`        VARCHAR(40)   NOT NULL COMMENT '数电发票号码(20位)或发票代码+发票号码',
  `line_seq`          INT           NOT NULL DEFAULT 1 COMMENT '同张发票内明细序号',
  `seller_tax_no`     VARCHAR(30)   DEFAULT NULL COMMENT '销方识别号',
  `seller_name`       VARCHAR(200)  NOT NULL COMMENT '销方名称',
  `buyer_tax_no`      VARCHAR(30)   DEFAULT NULL COMMENT '购方识别号',
  `buyer_name`        VARCHAR(200)  NOT NULL COMMENT '购买方名称',
  `issue_date`        DATE          NOT NULL COMMENT '开票日期',
  `tax_category_code` VARCHAR(30)   DEFAULT NULL COMMENT '税收分类编码',
  `goods_name`        VARCHAR(200)  NOT NULL COMMENT '货物或应税劳务名称原文',
  `goods_name_norm`   VARCHAR(120)  NOT NULL COMMENT '归一化品名(去*分类*前缀)',
  `unit`              VARCHAR(30)   DEFAULT NULL COMMENT '单位',
  `quantity`          DECIMAL(15,5) DEFAULT NULL COMMENT '数量',
  `unit_price`        DECIMAL(15,6) DEFAULT NULL COMMENT '单价',
  `amount`            DECIMAL(15,2) NOT NULL COMMENT '不含税金额',
  `tax_rate`          DECIMAL(5,2)  NOT NULL COMMENT '税率(%)',
  `tax_amount`        DECIMAL(15,2) NOT NULL COMMENT '税额',
  `total_amount`      DECIMAL(15,2) NOT NULL COMMENT '价税合计',
  `refundable_amount` DECIMAL(15,2) NOT NULL COMMENT '测算应退税额',
  `invoice_status`    VARCHAR(20)   NOT NULL COMMENT '正常/已红冲/作废',
  `is_positive`       TINYINT       NOT NULL DEFAULT 1 COMMENT '1=正数发票 0=负数',
  `remark`            VARCHAR(500)  DEFAULT NULL COMMENT '发票备注原文',
  `contract_no`       VARCHAR(100)  DEFAULT NULL COMMENT '自动提取或手工挂接的出口合同号',
  `tax_invoice_id`    BIGINT        DEFAULT NULL COMMENT '关联财务整票台账fin_tax_invoice.id',
  `match_source`      VARCHAR(20)   NOT NULL DEFAULT 'UNMATCHED' COMMENT 'AUTO_REMARK/MANUAL/MULTI/UNMATCHED',
  `source_values`     JSON          NOT NULL COMMENT '原始行完整保留',
  `source_file`       VARCHAR(255)  NOT NULL COMMENT '来源文件名',
  `imported_by`       BIGINT        NOT NULL,
  `imported_at`       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_tax_inv_line` (`company_id`,`invoice_no`,`line_seq`),
  KEY `idx_tax_inv_company_contract` (`company_id`,`contract_no`),
  KEY `idx_tax_inv_company_date` (`company_id`,`issue_date`),
  KEY `idx_tax_inv_company_match` (`company_id`,`match_source`),
  KEY `idx_etil_fin_inv` (`tax_invoice_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='电子税务局下载的退税进项发票明细';

CREATE TABLE IF NOT EXISTS `bank_refund_statement` (
  `id`                   BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`           BIGINT        NOT NULL,
  `bank_serial_no`       VARCHAR(100)  NOT NULL COMMENT '银行流水号(为空时用行SHA256前缀兜底)',
  `tx_time`              DATETIME      NOT NULL COMMENT '交易时间',
  `tx_date`              DATE          NOT NULL COMMENT '交易日期',
  `summary`              VARCHAR(100)  DEFAULT NULL COMMENT '摘要',
  `credit_amount`        DECIMAL(15,2) NOT NULL COMMENT '贷方发生额(实到退税额)',
  `counterparty_name`    VARCHAR(200)  DEFAULT NULL COMMENT '对方户名',
  `counterparty_account` VARCHAR(100)  DEFAULT NULL COMMENT '对方账号',
  `counterparty_bank`    VARCHAR(200)  DEFAULT NULL COMMENT '对方银行',
  `remark`               VARCHAR(500)  DEFAULT NULL COMMENT '备注信息(含电子退库/纳税人信息)',
  `fin_statement_id`     BIGINT        DEFAULT NULL COMMENT '关联通用多户银行流水fin_bank_statement.id',
  `allocated_amount`     DECIMAL(15,2) NOT NULL DEFAULT 0.00 COMMENT '已核销分配金额',
  `match_status`         VARCHAR(20)   NOT NULL DEFAULT 'UNMATCHED' COMMENT 'UNMATCHED/PARTIAL/MATCHED',
  `source_values`        JSON          NOT NULL COMMENT '原始行完整保留',
  `source_file`          VARCHAR(255)  NOT NULL COMMENT '来源文件名',
  `imported_by`          BIGINT        NOT NULL,
  `imported_at`          DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_bank_refund_serial` (`company_id`,`bank_serial_no`),
  UNIQUE KEY `uk_brs_fin_stmt` (`fin_statement_id`),
  KEY `idx_bank_refund_company_status` (`company_id`,`match_status`,`tx_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='银行对账单筛出的电子退库流水';

CREATE TABLE IF NOT EXISTS `export_tax_refund_match` (
  `id`                 BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`         BIGINT        NOT NULL,
  `contract_no`        VARCHAR(100)  NOT NULL COMMENT '出口合同号',
  `bank_statement_id`  BIGINT        NOT NULL COMMENT '关联银行退库流水ID',
  `matched_amount`     DECIMAL(15,2) NOT NULL COMMENT '本票分配的退库到账金额',
  `invoice_tax_total`  DECIMAL(15,2) NOT NULL COMMENT '核销时本票进项应退税额快照',
  `diff_amount`        DECIMAL(15,2) NOT NULL DEFAULT 0.00 COMMENT '实到与应退差额(matched-invoice)',
  `settlement_synced`  TINYINT       NOT NULL DEFAULT 0 COMMENT '1=已回写结算单 0=待回写',
  `sync_detail`        JSON          DEFAULT NULL COMMENT '回写明细[{settlement_id,settlement_no,order_id,amount,request_key}]',
  `remark`             VARCHAR(300)  DEFAULT NULL,
  `created_by`         BIGINT        NOT NULL,
  `created_at`         DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_tax_match_bank_contract` (`company_id`,`bank_statement_id`,`contract_no`),
  KEY `idx_tax_match_company_contract` (`company_id`,`contract_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='出口退税三源核销记录';

CREATE TABLE IF NOT EXISTS `fin_account` (
  `id`            BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`    BIGINT        NOT NULL,
  `code`          VARCHAR(20)   NOT NULL COMMENT '达泰现行4-2-2-2纯数字编码',
  `name`          VARCHAR(80)   NOT NULL COMMENT '科目名称',
  `parent_code`   VARCHAR(20)   DEFAULT NULL COMMENT '上级科目编码',
  `category`      ENUM('ASSET','LIABILITY','EQUITY','PL') NOT NULL COMMENT '科目类别',
  `normal_dir`    ENUM('DEBIT','CREDIT') NOT NULL COMMENT '余额方向',
  `is_leaf`       TINYINT       NOT NULL DEFAULT 1 COMMENT '1=末级可记账 0=上级',
  `aux_type`      ENUM('NONE','BANK','CUSTOMER','SUPPLIER','EMPLOYEE') NOT NULL DEFAULT 'NONE',
  `currency_mode` VARCHAR(10)   NOT NULL DEFAULT 'CNY' COMMENT 'CNY或外币代码如USD',
  `is_preset`     TINYINT       NOT NULL DEFAULT 1 COMMENT '1=系统预置 0=用户扩展',
  `enabled`       TINYINT       NOT NULL DEFAULT 1,
  `remark`        VARCHAR(200)  DEFAULT NULL,
  `created_at`    DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fin_acct` (`company_id`,`code`),
  KEY `idx_fin_acct_cat` (`company_id`,`category`,`enabled`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='财务会计科目表（达泰现行编码）';

CREATE TABLE IF NOT EXISTS `fin_period` (
  `id`                   BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`           BIGINT        NOT NULL,
  `period`               CHAR(7)       NOT NULL COMMENT 'YYYY-MM',
  `status`               ENUM('OPEN','CLOSED','REOPENED') NOT NULL DEFAULT 'OPEN',
  `closed_at`            DATETIME      DEFAULT NULL,
  `closed_by`            BIGINT        DEFAULT NULL,
  `reopen_reason`        VARCHAR(200)  DEFAULT NULL,
  `reopened_at`          DATETIME      DEFAULT NULL,
  `reopened_by`          BIGINT        DEFAULT NULL,
  `transfer_voucher_ids` JSON          DEFAULT NULL COMMENT '结转凭证ID数组',
  `created_at`           DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`           DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fin_period` (`company_id`,`period`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='财务会计期间与结账状态';

CREATE TABLE IF NOT EXISTS `fin_bank_account` (
  `id`                BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`        BIGINT        NOT NULL,
  `account_code`      VARCHAR(20)   NOT NULL COMMENT '1002下8位末级编码',
  `bank_name`         VARCHAR(100)  NOT NULL COMMENT '开户行及账户简称',
  `account_no_masked` VARCHAR(64)   DEFAULT NULL COMMENT '脱敏银行账号',
  `account_no_hash`   CHAR(64)      DEFAULT NULL COMMENT '完整账号SHA256用于自动匹配流水',
  `currency`          CHAR(3)       NOT NULL DEFAULT 'CNY',
  `parser_format`     ENUM('NJCB','CMBC','NBCB','GENERIC') NOT NULL DEFAULT 'GENERIC',
  `purpose`           VARCHAR(120)  DEFAULT NULL COMMENT '主要用途说明',
  `is_preset`         TINYINT       NOT NULL DEFAULT 0,
  `enabled`           TINYINT       NOT NULL DEFAULT 1,
  `created_by`        BIGINT        DEFAULT NULL,
  `created_at`        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fin_bank_code` (`company_id`,`account_code`),
  KEY `idx_fin_bank_hash` (`company_id`,`account_no_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='财务银行账户（默认6户支持扩展）';

CREATE TABLE IF NOT EXISTS `fin_opening_balance` (
  `id`                BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`        BIGINT        NOT NULL,
  `period`            CHAR(7)       NOT NULL COMMENT '建账启用期间YYYY-MM',
  `account_code`      VARCHAR(20)   NOT NULL,
  `bank_account_id`   BIGINT        DEFAULT NULL,
  `counterparty_type` VARCHAR(16)   NOT NULL DEFAULT 'NONE',
  `counterparty_id`   BIGINT        DEFAULT NULL,
  `counterparty_name` VARCHAR(120)  DEFAULT NULL,
  `currency`          CHAR(3)       NOT NULL DEFAULT 'CNY',
  `orig_debit`        DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `orig_credit`       DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `open_rate`         DECIMAL(15,6) DEFAULT NULL COMMENT '期初外币折算汇率',
  `debit`             DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `credit`            DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `locked`            TINYINT       NOT NULL DEFAULT 0,
  `updated_by`        BIGINT        DEFAULT NULL,
  `updated_at`        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_fin_open` (`company_id`,`period`,`account_code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='财务期初余额（含分户与外币原币汇率）';

CREATE TABLE IF NOT EXISTS `fin_bank_statement` (
  `id`                   BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`           BIGINT        NOT NULL,
  `bank_account_id`      BIGINT        NOT NULL,
  `tx_date`              DATE          NOT NULL,
  `tx_time`              DATETIME      DEFAULT NULL,
  `serial_no`            VARCHAR(100)  NOT NULL,
  `direction`            ENUM('IN','OUT') NOT NULL,
  `amount`               DECIMAL(15,2) NOT NULL,
  `currency`             CHAR(3)       NOT NULL DEFAULT 'CNY',
  `balance_after`        DECIMAL(15,2) DEFAULT NULL,
  `counterparty_name`    VARCHAR(160)  DEFAULT NULL,
  `counterparty_account` VARCHAR(80)   DEFAULT NULL,
  `summary`              VARCHAR(255)  DEFAULT NULL,
  `biz_kind`             VARCHAR(30)   DEFAULT NULL,
  `fx_pair_key`          VARCHAR(100)  DEFAULT NULL,
  `fx_rate`              DECIMAL(15,6) DEFAULT NULL,
  `fx_rate_source`       ENUM('SETTLEMENT','MANUAL','NONE') NOT NULL DEFAULT 'NONE',
  `dispatch_status`      ENUM('UNPUSHED','PUSHED','RETURNED','DONE') NOT NULL DEFAULT 'UNPUSHED',
  `match_status`         ENUM('UNMATCHED','PARTIAL','MATCHED') NOT NULL DEFAULT 'UNMATCHED',
  `voucher_id`           BIGINT        DEFAULT NULL,
  `source_file`          VARCHAR(255)  DEFAULT NULL,
  `imported_by`          BIGINT        DEFAULT NULL,
  `imported_at`          DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fin_bank_stmt` (`company_id`,`bank_account_id`,`serial_no`,`direction`,`amount`),
  KEY `idx_fin_bk_cp` (`company_id`,`tx_date`,`counterparty_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='通用多户银行流水';

CREATE TABLE IF NOT EXISTS `fin_bank_dispatch_log` (
  `id`             BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`     BIGINT        NOT NULL,
  `statement_id`   BIGINT        NOT NULL,
  `action`         ENUM('PUSH','RETURN','MATCH','UNMATCH') NOT NULL,
  `operator_id`    BIGINT        NOT NULL,
  `target_user_id` BIGINT        DEFAULT NULL,
  `remark`         VARCHAR(300)  DEFAULT NULL,
  `created_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_fin_disp_stmt` (`statement_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='银行流水出纳推送与退回日志';

CREATE TABLE IF NOT EXISTS `fin_tax_invoice` (
  `id`                      BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`              BIGINT        NOT NULL,
  `invoice_no`              VARCHAR(40)   NOT NULL,
  `invoice_code`            VARCHAR(30)   DEFAULT NULL,
  `paper_no`                VARCHAR(30)   DEFAULT NULL,
  `is_digital`              TINYINT       NOT NULL DEFAULT 1,
  `issue_date`              DATE          NOT NULL,
  `seller_name`             VARCHAR(160)  DEFAULT NULL,
  `seller_tax_no`           VARCHAR(40)   DEFAULT NULL,
  `buyer_name`              VARCHAR(160)  DEFAULT NULL,
  `buyer_tax_no`            VARCHAR(40)   DEFAULT NULL,
  `amount`                  DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `tax_amount`              DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `effective_tax_amount`    DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `total_amount`            DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `invoice_type`            VARCHAR(60)   DEFAULT NULL,
  `biz_type`                VARCHAR(40)   DEFAULT NULL,
  `invoice_status`          VARCHAR(20)   NOT NULL DEFAULT '正常',
  `risk_level`              VARCHAR(20)   DEFAULT NULL,
  `risk_status`             VARCHAR(20)   DEFAULT NULL,
  `red_lock_flag`           VARCHAR(20)   DEFAULT NULL,
  `contract_no`             VARCHAR(100)  DEFAULT NULL,
  `main_contract_no`        VARCHAR(100)  DEFAULT NULL,
  `usage_type`              ENUM('UNKNOWN','DEDUCT','REFUND','UNCHECKED','ABNORMAL') NOT NULL DEFAULT 'UNKNOWN',
  `deduct_rule_class`       TINYINT       NOT NULL DEFAULT 0 COMMENT '1报销月 2一年银行流水 3系统供应商 0留待后期',
  `deduct_tick_flag`        TINYINT       NOT NULL DEFAULT 0,
  `deduct_confirmed_period` CHAR(7)       DEFAULT NULL,
  `refund_confirmed_period` CHAR(7)       DEFAULT NULL,
  `import_source_flags`     JSON          DEFAULT NULL,
  `portal_reconcile_id`     BIGINT        DEFAULT NULL,
  `reimb_id`                BIGINT        DEFAULT NULL,
  `last_batch_no`           VARCHAR(60)   DEFAULT NULL,
  `updated_at`              DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fin_tax_inv` (`company_id`,`invoice_no`),
  KEY `idx_fin_inv_period` (`company_id`,`issue_date`,`usage_type`),
  KEY `idx_fin_inv_contract` (`company_id`,`contract_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='财务整票税务发票台账';

CREATE TABLE IF NOT EXISTS `fin_invoice_original` (
  `id`            BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`    BIGINT        NOT NULL,
  `invoice_no`    VARCHAR(40)   DEFAULT NULL,
  `is_digital`    TINYINT       NOT NULL DEFAULT 1,
  `source_type`   ENUM('FIN_BATCH','PORTAL_REUSE','EMPLOYEE_UPLOAD') NOT NULL,
  `source_ref_id` BIGINT        DEFAULT NULL,
  `file_url`      VARCHAR(500)  NOT NULL,
  `original_name` VARCHAR(255)  DEFAULT NULL,
  `file_hash`     CHAR(64)      NOT NULL,
  `uploaded_by`   BIGINT        DEFAULT NULL,
  `uploaded_at`   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fin_inv_orig_hash` (`company_id`,`file_hash`),
  KEY `idx_fin_inv_orig_no` (`company_id`,`invoice_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='发票原件台账（含门户复用与报销个人上传）';

CREATE TABLE IF NOT EXISTS `fin_vat_tick_batch` (
  `id`               BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`       BIGINT        NOT NULL,
  `period`           CHAR(7)       NOT NULL,
  `batch_no`         VARCHAR(40)   NOT NULL,
  `direction`        ENUM('EXPORT_TICK','IMPORT_CONFIRM') NOT NULL,
  `total_count`      INT           NOT NULL DEFAULT 0,
  `tick_yes_count`   INT           NOT NULL DEFAULT 0,
  `tick_yes_tax`     DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `file_url`         VARCHAR(500)  DEFAULT NULL,
  `payload_snapshot` JSON          DEFAULT NULL,
  `created_by`       BIGINT        DEFAULT NULL,
  `created_at`       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fin_vat_batch` (`company_id`,`batch_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='22列抵扣勾选表导出与用途确认回导批次';

CREATE TABLE IF NOT EXISTS `fin_refund_filing_batch` (
  `id`               BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`       BIGINT        NOT NULL,
  `filing_period`    CHAR(6)       NOT NULL COMMENT 'YYYYMM',
  `batch_no`         VARCHAR(20)   NOT NULL,
  `line_count`       INT           NOT NULL DEFAULT 0,
  `refundable_total` DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `diff_cost_total`  DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `status`           ENUM('IMPORTED','PARTIAL','MATCHED') NOT NULL DEFAULT 'IMPORTED',
  `matched_amount`   DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `cash_voucher_id`  BIGINT        DEFAULT NULL,
  `source_file`      VARCHAR(255)  DEFAULT NULL,
  `imported_by`      BIGINT        DEFAULT NULL,
  `imported_at`      DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fin_rf_batch` (`company_id`,`filing_period`,`batch_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='出口退税核准申报批次表';

CREATE TABLE IF NOT EXISTS `fin_refund_filing_line` (
  `id`               BIGINT        NOT NULL AUTO_INCREMENT,
  `batch_id`         BIGINT        NOT NULL,
  `company_id`       BIGINT        NOT NULL,
  `link_no`          VARCHAR(40)   NOT NULL,
  `invoice_no`       VARCHAR(40)   NOT NULL,
  `contract_no`      VARCHAR(100)  DEFAULT NULL,
  `declaration_no`   VARCHAR(21)   DEFAULT NULL,
  `export_fob_rmb`   DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `decl_tax_base`    DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `refundable_tax`   DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `acq_total_amount` DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `acq_tax_amount`   DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `cost_diff`        DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `diff_status`      VARCHAR(20)   NOT NULL DEFAULT 'OK',
  PRIMARY KEY (`id`),
  KEY `idx_fin_rfl_batch` (`batch_id`),
  KEY `idx_fin_rfl_inv` (`company_id`,`invoice_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='出口退税核准申报与双表尾差明细';

CREATE TABLE IF NOT EXISTS `fin_payroll_fixed` (
  `id`              BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`      BIGINT        NOT NULL,
  `emp_no`          VARCHAR(30)   NOT NULL,
  `emp_name`        VARCHAR(60)   NOT NULL,
  `id_card_hash`    CHAR(64)      DEFAULT NULL,
  `department`      VARCHAR(60)   DEFAULT NULL,
  `base_salary`     DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `fixed_allowance` DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `est_net_salary`  DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `enabled`         TINYINT       NOT NULL DEFAULT 1,
  `updated_by`      BIGINT        DEFAULT NULL,
  `updated_at`      DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fin_pay_fixed` (`company_id`,`emp_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='固定工资维护标准表';

CREATE TABLE IF NOT EXISTS `fin_payroll_run` (
  `id`                    BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`            BIGINT        NOT NULL,
  `period`                CHAR(7)       NOT NULL,
  `status`                ENUM('DRAFT','CASHIER_CONFIRMED','PAID_BOOKED','DEDUCT_VERIFIED','SETTLED') NOT NULL DEFAULT 'DRAFT',
  `gross_total`           DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `net_paid_total`        DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `social_personal_total` DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `social_unit_total`     DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `fund_personal_total`   DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `fund_unit_total`       DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `iit_total`             DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `total_cost`            DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `cashier_confirmed_by`  BIGINT        DEFAULT NULL,
  `cashier_confirmed_at`  DATETIME      DEFAULT NULL,
  `pay_bank_statement_id` BIGINT        DEFAULT NULL,
  `pay_voucher_id`        BIGINT        DEFAULT NULL,
  `settle_voucher_id`     BIGINT        DEFAULT NULL,
  `settled_at`            DATETIME      DEFAULT NULL,
  `created_at`            DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`            DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fin_pay_run` (`company_id`,`period`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='月度工资四步倒序核算批次';

CREATE TABLE IF NOT EXISTS `fin_payroll_item` (
  `id`                 BIGINT        NOT NULL AUTO_INCREMENT,
  `run_id`             BIGINT        NOT NULL,
  `company_id`         BIGINT        NOT NULL,
  `emp_no`             VARCHAR(30)   NOT NULL,
  `emp_name`           VARCHAR(60)   NOT NULL,
  `gross_amount`       DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `pension_personal`   DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `medical_personal`   DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `unemploy_personal`  DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `fund_personal`      DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `iit_amount`         DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `net_paid_amount`    DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `social_unit_amount` DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `fund_unit_amount`   DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `emp_total_cost`     DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `tax_period`         CHAR(7)       DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fin_pay_item` (`run_id`,`emp_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='月度工资明细（工资条/成本表/所得表数据源）';

CREATE TABLE IF NOT EXISTS `fin_payroll_deduct_recon` (
  `id`                BIGINT        NOT NULL AUTO_INCREMENT,
  `run_id`            BIGINT        NOT NULL,
  `company_id`        BIGINT        NOT NULL,
  `deduct_kind`       ENUM('SOCIAL_MEDICAL','HOUSING_FUND','IIT') NOT NULL,
  `personal_amount`   DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `unit_amount`       DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `expected_total`    DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `bank_actual_total` DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `diff_amount`       DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `bank_statement_id` BIGINT        DEFAULT NULL,
  `status`            ENUM('MATCHED','MISMATCH') NOT NULL DEFAULT 'MISMATCH',
  `verified_by`       BIGINT        DEFAULT NULL,
  `verified_at`       DATETIME      DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fin_pay_ded` (`run_id`,`deduct_kind`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='社保医疗及公积金银行扣款核对';

CREATE TABLE IF NOT EXISTS `fin_reimbursement` (
  `id`                    BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`            BIGINT        NOT NULL,
  `reimb_no`              VARCHAR(40)   NOT NULL,
  `applicant_user_id`     BIGINT        NOT NULL,
  `applicant_name`        VARCHAR(60)   NOT NULL,
  `department`            VARCHAR(60)   DEFAULT NULL,
  `trip_start`            DATE          DEFAULT NULL,
  `trip_end`              DATE          DEFAULT NULL,
  `submit_date`           DATE          NOT NULL,
  `travel_days`           INT           NOT NULL DEFAULT 0,
  `subsidy_amount`        DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `claim_total`           DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `vat_tax_total`         DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `status`                ENUM('DRAFT','SUBMITTED','REJECTED','APPROVED','PAID','DEFERRED_NEXT','VOIDED') NOT NULL DEFAULT 'DRAFT',
  `approver_id`           BIGINT        DEFAULT NULL,
  `approved_at`           DATETIME      DEFAULT NULL,
  `reject_reason`         VARCHAR(200)  DEFAULT NULL,
  `pay_bank_statement_id` BIGINT        DEFAULT NULL,
  `pay_date`              DATE          DEFAULT NULL,
  `pay_month`             CHAR(7)       DEFAULT NULL,
  `voucher_id`            BIGINT        DEFAULT NULL,
  `created_at`            DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`            DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fin_reimb_no` (`company_id`,`reimb_no`),
  KEY `idx_fin_reimb_paym` (`company_id`,`pay_month`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='员工报销主表';

CREATE TABLE IF NOT EXISTS `fin_reimbursement_item` (
  `id`                   BIGINT        NOT NULL AUTO_INCREMENT,
  `reimb_id`             BIGINT        NOT NULL,
  `zone`                 ENUM('TRAVEL','EXPENSE') NOT NULL,
  `category`             VARCHAR(40)   NOT NULL,
  `account_code`         VARCHAR(20)   NOT NULL,
  `route_or_desc`        VARCHAR(160)  DEFAULT NULL,
  `is_tax_exempt_subsidy` TINYINT      NOT NULL DEFAULT 0,
  `invoice_no`           VARCHAR(40)   DEFAULT NULL,
  `invoice_date`         DATE          DEFAULT NULL,
  `face_amount`          DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `claim_amount`         DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `vat_deductible_tax`   DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `orig_file_id`         BIGINT        DEFAULT NULL,
  `dup_check_status`     VARCHAR(20)   NOT NULL DEFAULT 'PENDING',
  PRIMARY KEY (`id`),
  KEY `idx_fin_reimb_item_inv` (`invoice_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='员工报销差旅与费用双区明细';

CREATE TABLE IF NOT EXISTS `fin_voucher` (
  `id`               BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`       BIGINT        NOT NULL,
  `period`           CHAR(7)       NOT NULL,
  `voucher_word`     VARCHAR(8)    NOT NULL DEFAULT '记',
  `voucher_no`       INT           NOT NULL,
  `voucher_date`     DATE          NOT NULL,
  `memo`             VARCHAR(160)  NOT NULL,
  `attachment_count` INT           NOT NULL DEFAULT 0,
  `source_type`      VARCHAR(30)   NOT NULL DEFAULT 'MANUAL',
  `source_id`        VARCHAR(80)   NOT NULL,
  `debit_total`      DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `credit_total`     DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `status`           ENUM('DRAFT','POSTED','REVERSED') NOT NULL DEFAULT 'DRAFT',
  `editable_lines`   TINYINT       NOT NULL DEFAULT 0,
  `is_transfer`      TINYINT       NOT NULL DEFAULT 0,
  `reversed_from_id` BIGINT        DEFAULT NULL,
  `reverse_reason`   VARCHAR(200)  DEFAULT NULL,
  `created_by`       BIGINT        DEFAULT NULL,
  `posted_by`        BIGINT        DEFAULT NULL,
  `posted_at`        DATETIME      DEFAULT NULL,
  `created_at`       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fin_vch_no` (`company_id`,`period`,`voucher_word`,`voucher_no`),
  UNIQUE KEY `uk_fin_vch_src` (`company_id`,`source_type`,`source_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='财务记账凭证主表';

CREATE TABLE IF NOT EXISTS `fin_voucher_line` (
  `id`                BIGINT        NOT NULL AUTO_INCREMENT,
  `voucher_id`        BIGINT        NOT NULL,
  `company_id`        BIGINT        NOT NULL,
  `period`            CHAR(7)       NOT NULL,
  `line_no`           INT           NOT NULL,
  `summary`           VARCHAR(160)  NOT NULL,
  `account_code`      VARCHAR(20)   NOT NULL,
  `bank_account_id`   BIGINT        DEFAULT NULL,
  `counterparty_type` ENUM('NONE','CUSTOMER','SUPPLIER','EMPLOYEE') NOT NULL DEFAULT 'NONE',
  `counterparty_id`   BIGINT        DEFAULT NULL,
  `counterparty_name` VARCHAR(120)  DEFAULT NULL,
  `currency`          CHAR(3)       NOT NULL DEFAULT 'CNY',
  `orig_amount`       DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `exchange_rate`     DECIMAL(15,6) DEFAULT NULL,
  `debit`             DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `credit`            DECIMAL(15,2) NOT NULL DEFAULT 0.00,
  `cash_flow_code`    VARCHAR(20)   DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_fin_vl_acct` (`company_id`,`period`,`account_code`),
  KEY `idx_fin_vl_bank` (`company_id`,`bank_account_id`,`period`),
  KEY `idx_fin_vl_party` (`company_id`,`counterparty_type`,`counterparty_id`,`account_code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='财务记账凭证明细行（含往来名称与原币汇率）';

CREATE TABLE IF NOT EXISTS `fin_report_snapshot` (
  `id`            BIGINT        NOT NULL AUTO_INCREMENT,
  `company_id`    BIGINT        NOT NULL,
  `period`        CHAR(7)       NOT NULL,
  `report_kind`   ENUM('MONTH','QUARTER','YEAR') NOT NULL DEFAULT 'MONTH',
  `data_json`     JSON          NOT NULL,
  `check_passed`  TINYINT       NOT NULL DEFAULT 1,
  `xlsx_file_url` VARCHAR(500)  DEFAULT NULL,
  `created_by`    BIGINT        DEFAULT NULL,
  `created_at`    DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_fin_rep_snap` (`company_id`,`period`,`report_kind`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='财务报表与税局6表导出快照';

-- —— 逐列补齐 + 类型同步(缺列补列;列在但类型≠HEAD 则 MODIFY,含枚举扩值/列宽) ——
-- sys_user
CALL _i9_add_col('sys_user','username',"VARCHAR(50)  NOT NULL COMMENT '登录用户名'");
CALL _i9_sync_col('sys_user','username',"VARCHAR(50)","VARCHAR(50)  NOT NULL COMMENT '登录用户名'");
CALL _i9_add_col('sys_user','password',"VARCHAR(255) NOT NULL COMMENT '密码(bcrypt)'");
CALL _i9_sync_col('sys_user','password',"VARCHAR(255)","VARCHAR(255) NOT NULL COMMENT '密码(bcrypt)'");
CALL _i9_add_col('sys_user','real_name',"VARCHAR(50)  NOT NULL COMMENT '真实姓名'");
CALL _i9_sync_col('sys_user','real_name',"VARCHAR(50)","VARCHAR(50)  NOT NULL COMMENT '真实姓名'");
CALL _i9_add_col('sys_user','role',"ENUM('ADMIN','BUSINESS','FINANCE','CASHIER','PATTERNMAKER','SUPERVISOR','SAMPLE_MAKER','SHIPPING') NOT NULL DEFAULT 'BUSINESS'");
CALL _i9_sync_col('sys_user','role',"ENUM('ADMIN','BUSINESS','FINANCE','CASHIER','PATTERNMAKER','SUPERVISOR','SAMPLE_MAKER','SHIPPING')","ENUM('ADMIN','BUSINESS','FINANCE','CASHIER','PATTERNMAKER','SUPERVISOR','SAMPLE_MAKER','SHIPPING') NOT NULL DEFAULT 'BUSINESS'");
CALL _i9_add_col('sys_user','status',"TINYINT      NOT NULL DEFAULT 1 COMMENT '1=启用 0=停用'");
CALL _i9_sync_col('sys_user','status',"TINYINT","TINYINT      NOT NULL DEFAULT 1 COMMENT '1=启用 0=停用'");
CALL _i9_add_col('sys_user','menu_keys',"JSON         NULL COMMENT '账号级菜单权限(JSON数组);NULL=按角色默认菜单'");
CALL _i9_sync_col('sys_user','menu_keys',"JSON","JSON         NULL COMMENT '账号级菜单权限(JSON数组);NULL=按角色默认菜单'");
CALL _i9_add_col('sys_user','created_at',"DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('sys_user','created_at',"DATETIME","DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('sys_user','updated_at',"DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('sys_user','updated_at',"DATETIME","DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- sys_sequence
CALL _i9_add_col('sys_sequence','name',"VARCHAR(64) NOT NULL COMMENT '计数器名(与 Redis seq:* key 同名)'");
CALL _i9_sync_col('sys_sequence','name',"VARCHAR(64)","VARCHAR(64) NOT NULL COMMENT '计数器名(与 Redis seq:* key 同名)'");
CALL _i9_add_col('sys_sequence','value',"BIGINT      NOT NULL DEFAULT 0 COMMENT '已发出的最大序号(影子计数,Redis 挂时行锁兜底发号)'");
CALL _i9_sync_col('sys_sequence','value',"BIGINT","BIGINT      NOT NULL DEFAULT 0 COMMENT '已发出的最大序号(影子计数,Redis 挂时行锁兜底发号)'");
CALL _i9_add_col('sys_sequence','updated_at',"DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('sys_sequence','updated_at',"DATETIME","DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- sys_dict
CALL _i9_add_col('sys_dict','type',"VARCHAR(40)  NOT NULL COMMENT '字典类别'");
CALL _i9_sync_col('sys_dict','type',"VARCHAR(40)","VARCHAR(40)  NOT NULL COMMENT '字典类别'");
CALL _i9_add_col('sys_dict','label',"VARCHAR(100) NOT NULL COMMENT '显示值'");
CALL _i9_sync_col('sys_dict','label',"VARCHAR(100)","VARCHAR(100) NOT NULL COMMENT '显示值'");
CALL _i9_add_col('sys_dict','value',"VARCHAR(100) DEFAULT NULL COMMENT '附加值(币种字典存默认汇率)'");
CALL _i9_sync_col('sys_dict','value',"VARCHAR(100)","VARCHAR(100) DEFAULT NULL COMMENT '附加值(币种字典存默认汇率)'");
CALL _i9_add_col('sys_dict','sort',"INT          NOT NULL DEFAULT 0");
CALL _i9_sync_col('sys_dict','sort',"INT","INT          NOT NULL DEFAULT 0");
CALL _i9_add_col('sys_dict','status',"TINYINT      NOT NULL DEFAULT 1");
CALL _i9_sync_col('sys_dict','status',"TINYINT","TINYINT      NOT NULL DEFAULT 1");
CALL _i9_add_col('sys_dict','created_at',"DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('sys_dict','created_at',"DATETIME","DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- supplier_account
CALL _i9_add_col('supplier_account','account',"VARCHAR(50)  NOT NULL COMMENT '登录账号'");
CALL _i9_sync_col('supplier_account','account',"VARCHAR(50)","VARCHAR(50)  NOT NULL COMMENT '登录账号'");
CALL _i9_add_col('supplier_account','password',"VARCHAR(255) NOT NULL COMMENT '密码(bcrypt)'");
CALL _i9_sync_col('supplier_account','password',"VARCHAR(255)","VARCHAR(255) NOT NULL COMMENT '密码(bcrypt)'");
CALL _i9_add_col('supplier_account','factory_id',"BIGINT       NOT NULL COMMENT '关联工厂'");
CALL _i9_sync_col('supplier_account','factory_id',"BIGINT","BIGINT       NOT NULL COMMENT '关联工厂'");
CALL _i9_add_col('supplier_account','status',"TINYINT      NOT NULL DEFAULT 1 COMMENT '1=启用 0=禁用'");
CALL _i9_sync_col('supplier_account','status',"TINYINT","TINYINT      NOT NULL DEFAULT 1 COMMENT '1=启用 0=禁用'");
CALL _i9_add_col('supplier_account','last_login_at',"DATETIME     DEFAULT NULL");
CALL _i9_sync_col('supplier_account','last_login_at',"DATETIME","DATETIME     DEFAULT NULL");
CALL _i9_add_col('supplier_account','created_at',"DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('supplier_account','created_at',"DATETIME","DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('supplier_account','updated_at',"DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('supplier_account','updated_at',"DATETIME","DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- factory
CALL _i9_add_col('factory','factory_no',"VARCHAR(20)   NOT NULL COMMENT '厂商编号 S001（自动生成/大写/唯一）'");
CALL _i9_sync_col('factory','factory_no',"VARCHAR(20)","VARCHAR(20)   NOT NULL COMMENT '厂商编号 S001（自动生成/大写/唯一）'");
CALL _i9_add_col('factory','display_no',"VARCHAR(20) DEFAULT NULL COMMENT '业务显示编号'");
CALL _i9_sync_col('factory','display_no',"VARCHAR(20)","VARCHAR(20) DEFAULT NULL COMMENT '业务显示编号'");
CALL _i9_add_col('factory','type',"ENUM('FABRIC','ACCESSORY','OUTSOURCE','FORWARDER','TESTING','EXPORT','OTHER') NOT NULL DEFAULT 'FABRIC' COMMENT '工厂主身份'");
CALL _i9_sync_col('factory','type',"ENUM('FABRIC','ACCESSORY','OUTSOURCE','FORWARDER','TESTING','EXPORT','OTHER')","ENUM('FABRIC','ACCESSORY','OUTSOURCE','FORWARDER','TESTING','EXPORT','OTHER') NOT NULL DEFAULT 'FABRIC' COMMENT '工厂主身份'");
CALL _i9_add_col('factory','extra_types',"VARCHAR(100)   DEFAULT NULL COMMENT '附加身份(逗号分隔,工厂双身份)'");
CALL _i9_sync_col('factory','extra_types',"VARCHAR(100)","VARCHAR(100)   DEFAULT NULL COMMENT '附加身份(逗号分隔,工厂双身份)'");
CALL _i9_add_col('factory','seal_url',"VARCHAR(500)  DEFAULT NULL COMMENT '供应商电子章图片(盖章后PDF落款贴章,A3)'");
CALL _i9_sync_col('factory','seal_url',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL COMMENT '供应商电子章图片(盖章后PDF落款贴章,A3)'");
CALL _i9_add_col('factory','can_invoice',"TINYINT       NOT NULL DEFAULT 1 COMMENT '能否开票 1=是 0=否'");
CALL _i9_sync_col('factory','can_invoice',"TINYINT","TINYINT       NOT NULL DEFAULT 1 COMMENT '能否开票 1=是 0=否'");
CALL _i9_add_col('factory','name',"VARCHAR(100)  NOT NULL COMMENT '厂商名称（唯一）'");
CALL _i9_sync_col('factory','name',"VARCHAR(100)","VARCHAR(100)  NOT NULL COMMENT '厂商名称（唯一）'");
CALL _i9_add_col('factory','short_name',"VARCHAR(50)   DEFAULT NULL COMMENT '简称'");
CALL _i9_sync_col('factory','short_name',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '简称'");
CALL _i9_add_col('factory','contact_name',"VARCHAR(50)   DEFAULT NULL COMMENT '主联系人（自动取子表首行）'");
CALL _i9_sync_col('factory','contact_name',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '主联系人（自动取子表首行）'");
CALL _i9_add_col('factory','contact_phone',"VARCHAR(30)   DEFAULT NULL COMMENT '主联系电话（自动取子表首行）'");
CALL _i9_sync_col('factory','contact_phone',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '主联系电话（自动取子表首行）'");
CALL _i9_add_col('factory','province',"VARCHAR(30)   DEFAULT NULL COMMENT '所在省份'");
CALL _i9_sync_col('factory','province',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '所在省份'");
CALL _i9_add_col('factory','city',"VARCHAR(30)   DEFAULT NULL COMMENT '所在城市'");
CALL _i9_sync_col('factory','city',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '所在城市'");
CALL _i9_add_col('factory','address',"VARCHAR(200)  DEFAULT NULL COMMENT '详细地址'");
CALL _i9_sync_col('factory','address',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL COMMENT '详细地址'");
CALL _i9_add_col('factory','business_scope',"VARCHAR(200)  DEFAULT NULL COMMENT '业务范围'");
CALL _i9_sync_col('factory','business_scope',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL COMMENT '业务范围'");
CALL _i9_add_col('factory','grade',"VARCHAR(10)    DEFAULT NULL COMMENT '信用等级A/B/C'");
CALL _i9_sync_col('factory','grade',"VARCHAR(10)","VARCHAR(10)    DEFAULT NULL COMMENT '信用等级A/B/C'");
CALL _i9_add_col('factory','develop_date',"DATE          DEFAULT NULL COMMENT '开发时间'");
CALL _i9_sync_col('factory','develop_date',"DATE","DATE          DEFAULT NULL COMMENT '开发时间'");
CALL _i9_add_col('factory','bank_name',"VARCHAR(100)  DEFAULT NULL COMMENT '开户银行'");
CALL _i9_sync_col('factory','bank_name',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '开户银行'");
CALL _i9_add_col('factory','bank_account',"VARCHAR(40)   DEFAULT NULL COMMENT '银行帐号'");
CALL _i9_sync_col('factory','bank_account',"VARCHAR(40)","VARCHAR(40)   DEFAULT NULL COMMENT '银行帐号'");
CALL _i9_add_col('factory','tax_no',"VARCHAR(30)   DEFAULT NULL COMMENT '公司税号'");
CALL _i9_sync_col('factory','tax_no',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '公司税号'");
CALL _i9_add_col('factory','invoice_phone',"VARCHAR(30)   DEFAULT NULL COMMENT '开票电话'");
CALL _i9_sync_col('factory','invoice_phone',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '开票电话'");
CALL _i9_add_col('factory','invoice_address',"VARCHAR(200) DEFAULT NULL COMMENT '开票地址'");
CALL _i9_sync_col('factory','invoice_address',"VARCHAR(200)","VARCHAR(200) DEFAULT NULL COMMENT '开票地址'");
CALL _i9_add_col('factory','bank_name2',"VARCHAR(100)  DEFAULT NULL COMMENT '开户银行(2)'");
CALL _i9_sync_col('factory','bank_name2',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '开户银行(2)'");
CALL _i9_add_col('factory','bank_account2',"VARCHAR(40)   DEFAULT NULL COMMENT '银行帐号(2)'");
CALL _i9_sync_col('factory','bank_account2',"VARCHAR(40)","VARCHAR(40)   DEFAULT NULL COMMENT '银行帐号(2)'");
CALL _i9_add_col('factory','tax_no2',"VARCHAR(30)   DEFAULT NULL COMMENT '公司税号(2)'");
CALL _i9_sync_col('factory','tax_no2',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '公司税号(2)'");
CALL _i9_add_col('factory','invoice_phone2',"VARCHAR(30)   DEFAULT NULL COMMENT '开票电话(2)'");
CALL _i9_sync_col('factory','invoice_phone2',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '开票电话(2)'");
CALL _i9_add_col('factory','invoice_address2',"VARCHAR(200) DEFAULT NULL COMMENT '开票地址(2)'");
CALL _i9_sync_col('factory','invoice_address2',"VARCHAR(200)","VARCHAR(200) DEFAULT NULL COMMENT '开票地址(2)'");
CALL _i9_add_col('factory','legal_rep',"VARCHAR(50)   DEFAULT NULL COMMENT '法人代表'");
CALL _i9_sync_col('factory','legal_rep',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '法人代表'");
CALL _i9_add_col('factory','registered_capital',"BIGINT    DEFAULT NULL COMMENT '注册资金'");
CALL _i9_sync_col('factory','registered_capital',"BIGINT","BIGINT    DEFAULT NULL COMMENT '注册资金'");
CALL _i9_add_col('factory','established_date',"DATE        DEFAULT NULL COMMENT '设立时间'");
CALL _i9_sync_col('factory','established_date',"DATE","DATE        DEFAULT NULL COMMENT '设立时间'");
CALL _i9_add_col('factory','annual_sales',"DECIMAL(16,2) DEFAULT NULL COMMENT '年销售额'");
CALL _i9_sync_col('factory','annual_sales',"DECIMAL(16,2)","DECIMAL(16,2) DEFAULT NULL COMMENT '年销售额'");
CALL _i9_add_col('factory','representative_customers',"VARCHAR(200) DEFAULT NULL COMMENT '代表客户'");
CALL _i9_sync_col('factory','representative_customers',"VARCHAR(200)","VARCHAR(200) DEFAULT NULL COMMENT '代表客户'");
CALL _i9_add_col('factory','quality_certs',"TEXT          DEFAULT NULL COMMENT '质量证书'");
CALL _i9_sync_col('factory','quality_certs',"TEXT","TEXT          DEFAULT NULL COMMENT '质量证书'");
CALL _i9_add_col('factory','remark',"TEXT          DEFAULT NULL COMMENT '备注'");
CALL _i9_sync_col('factory','remark',"TEXT","TEXT          DEFAULT NULL COMMENT '备注'");
CALL _i9_add_col('factory','last_trade_date',"DATE         DEFAULT NULL COMMENT '最后交易日期（列表超期标红）'");
CALL _i9_sync_col('factory','last_trade_date',"DATE","DATE         DEFAULT NULL COMMENT '最后交易日期（列表超期标红）'");
CALL _i9_add_col('factory','status',"TINYINT       NOT NULL DEFAULT 1 COMMENT '1=启用 0=停用'");
CALL _i9_sync_col('factory','status',"TINYINT","TINYINT       NOT NULL DEFAULT 1 COMMENT '1=启用 0=停用'");
CALL _i9_add_col('factory','created_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('factory','created_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('factory','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('factory','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('factory','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('factory','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_add_col('factory','deleted',"TINYINT       NOT NULL DEFAULT 0");
CALL _i9_sync_col('factory','deleted',"TINYINT","TINYINT       NOT NULL DEFAULT 0");

-- factory_contact
CALL _i9_add_col('factory_contact','factory_id',"BIGINT       NOT NULL");
CALL _i9_sync_col('factory_contact','factory_id',"BIGINT","BIGINT       NOT NULL");
CALL _i9_add_col('factory_contact','sort_order',"INT          NOT NULL DEFAULT 0");
CALL _i9_sync_col('factory_contact','sort_order',"INT","INT          NOT NULL DEFAULT 0");
CALL _i9_add_col('factory_contact','name',"VARCHAR(50)  DEFAULT NULL COMMENT '姓名'");
CALL _i9_sync_col('factory_contact','name',"VARCHAR(50)","VARCHAR(50)  DEFAULT NULL COMMENT '姓名'");
CALL _i9_add_col('factory_contact','department',"VARCHAR(50)  DEFAULT NULL COMMENT '部门'");
CALL _i9_sync_col('factory_contact','department',"VARCHAR(50)","VARCHAR(50)  DEFAULT NULL COMMENT '部门'");
CALL _i9_add_col('factory_contact','title',"VARCHAR(50)  DEFAULT NULL COMMENT '职务'");
CALL _i9_sync_col('factory_contact','title',"VARCHAR(50)","VARCHAR(50)  DEFAULT NULL COMMENT '职务'");
CALL _i9_add_col('factory_contact','phone',"VARCHAR(30)  DEFAULT NULL COMMENT '电话号码'");
CALL _i9_sync_col('factory_contact','phone',"VARCHAR(30)","VARCHAR(30)  DEFAULT NULL COMMENT '电话号码'");
CALL _i9_add_col('factory_contact','mobile',"VARCHAR(30)  DEFAULT NULL COMMENT '手机号码'");
CALL _i9_sync_col('factory_contact','mobile',"VARCHAR(30)","VARCHAR(30)  DEFAULT NULL COMMENT '手机号码'");
CALL _i9_add_col('factory_contact','email',"VARCHAR(100) DEFAULT NULL COMMENT '电子邮件'");
CALL _i9_sync_col('factory_contact','email',"VARCHAR(100)","VARCHAR(100) DEFAULT NULL COMMENT '电子邮件'");
CALL _i9_add_col('factory_contact','remark',"VARCHAR(200) DEFAULT NULL COMMENT '备注'");
CALL _i9_sync_col('factory_contact','remark',"VARCHAR(200)","VARCHAR(200) DEFAULT NULL COMMENT '备注'");

-- customer
CALL _i9_add_col('customer','customer_no',"VARCHAR(20)   NOT NULL COMMENT '客户编号 CN001（自动生成/唯一）'");
CALL _i9_sync_col('customer','customer_no',"VARCHAR(20)","VARCHAR(20)   NOT NULL COMMENT '客户编号 CN001（自动生成/唯一）'");
CALL _i9_add_col('customer','name',"VARCHAR(100)  NOT NULL COMMENT '客户名称（唯一）'");
CALL _i9_sync_col('customer','name',"VARCHAR(100)","VARCHAR(100)  NOT NULL COMMENT '客户名称（唯一）'");
CALL _i9_add_col('customer','short_name',"VARCHAR(50)   DEFAULT NULL");
CALL _i9_sync_col('customer','short_name',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL");
CALL _i9_add_col('customer','type',"ENUM('MIDDLEMAN','BUYER','BOTH') NOT NULL DEFAULT 'MIDDLEMAN' COMMENT '客户类型 中间商/最终买家/两者兼任'");
CALL _i9_sync_col('customer','type',"ENUM('MIDDLEMAN','BUYER','BOTH')","ENUM('MIDDLEMAN','BUYER','BOTH') NOT NULL DEFAULT 'MIDDLEMAN' COMMENT '客户类型 中间商/最终买家/两者兼任'");
CALL _i9_add_col('customer','related_middleman',"VARCHAR(200) DEFAULT NULL COMMENT '关联中间商（买家必填，中间商ID逗号串）'");
CALL _i9_sync_col('customer','related_middleman',"VARCHAR(200)","VARCHAR(200) DEFAULT NULL COMMENT '关联中间商（买家必填，中间商ID逗号串）'");
CALL _i9_add_col('customer','trade_country',"VARCHAR(50)   DEFAULT NULL COMMENT '贸易国别'");
CALL _i9_sync_col('customer','trade_country',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '贸易国别'");
CALL _i9_add_col('customer','country_region',"VARCHAR(50)   DEFAULT NULL COMMENT '国家区域（随贸易国别带出）'");
CALL _i9_sync_col('customer','country_region',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '国家区域（随贸易国别带出）'");
CALL _i9_add_col('customer','city',"VARCHAR(50)   DEFAULT NULL COMMENT '所在城市'");
CALL _i9_sync_col('customer','city',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '所在城市'");
CALL _i9_add_col('customer','homepage',"VARCHAR(200)  DEFAULT NULL COMMENT '公司主页'");
CALL _i9_sync_col('customer','homepage',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL COMMENT '公司主页'");
CALL _i9_add_col('customer','address',"VARCHAR(200)  DEFAULT NULL COMMENT '详细地址'");
CALL _i9_sync_col('customer','address',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL COMMENT '详细地址'");
CALL _i9_add_col('customer','price_terms',"VARCHAR(50)   DEFAULT NULL COMMENT '价格条款'");
CALL _i9_sync_col('customer','price_terms',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '价格条款'");
CALL _i9_add_col('customer','settlement_method',"VARCHAR(50) DEFAULT NULL COMMENT '结汇方式'");
CALL _i9_sync_col('customer','settlement_method',"VARCHAR(50)","VARCHAR(50) DEFAULT NULL COMMENT '结汇方式'");
CALL _i9_add_col('customer','grade',"ENUM('A','B','C') DEFAULT NULL COMMENT '信用等级'");
CALL _i9_sync_col('customer','grade',"ENUM('A','B','C')","ENUM('A','B','C') DEFAULT NULL COMMENT '信用等级'");
CALL _i9_add_col('customer','cooperation_level',"VARCHAR(20) DEFAULT NULL COMMENT '合作等级'");
CALL _i9_sync_col('customer','cooperation_level',"VARCHAR(20)","VARCHAR(20) DEFAULT NULL COMMENT '合作等级'");
CALL _i9_add_col('customer','customer_source',"VARCHAR(50)   DEFAULT NULL COMMENT '客户来源'");
CALL _i9_sync_col('customer','customer_source',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '客户来源'");
CALL _i9_add_col('customer','payment_days',"INT           DEFAULT NULL COMMENT '付款期限（天）'");
CALL _i9_sync_col('customer','payment_days',"INT","INT           DEFAULT NULL COMMENT '付款期限（天）'");
CALL _i9_add_col('customer','business_scope',"VARCHAR(200)  DEFAULT NULL COMMENT '业务范围'");
CALL _i9_sync_col('customer','business_scope',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL COMMENT '业务范围'");
CALL _i9_add_col('customer','salesperson',"VARCHAR(50)   DEFAULT NULL COMMENT '外销员'");
CALL _i9_sync_col('customer','salesperson',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '外销员'");
CALL _i9_add_col('customer','develop_date',"DATE          DEFAULT NULL COMMENT '开发时间'");
CALL _i9_sync_col('customer','develop_date',"DATE","DATE          DEFAULT NULL COMMENT '开发时间'");
CALL _i9_add_col('customer','spare1',"VARCHAR(100)  DEFAULT NULL COMMENT '备用字段1'");
CALL _i9_sync_col('customer','spare1',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '备用字段1'");
CALL _i9_add_col('customer','spare2',"VARCHAR(100)  DEFAULT NULL COMMENT '备用字段2'");
CALL _i9_sync_col('customer','spare2',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '备用字段2'");
CALL _i9_add_col('customer','spare3',"VARCHAR(100)  DEFAULT NULL COMMENT '备用字段3'");
CALL _i9_sync_col('customer','spare3',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '备用字段3'");
CALL _i9_add_col('customer','delivery_address',"TEXT         DEFAULT NULL COMMENT '收货地址'");
CALL _i9_sync_col('customer','delivery_address',"TEXT","TEXT         DEFAULT NULL COMMENT '收货地址'");
CALL _i9_add_col('customer','front_mark',"TEXT          DEFAULT NULL COMMENT '正面唛头'");
CALL _i9_sync_col('customer','front_mark',"TEXT","TEXT          DEFAULT NULL COMMENT '正面唛头'");
CALL _i9_add_col('customer','side_mark',"TEXT          DEFAULT NULL COMMENT '侧面唛头'");
CALL _i9_sync_col('customer','side_mark',"TEXT","TEXT          DEFAULT NULL COMMENT '侧面唛头'");
CALL _i9_add_col('customer','inner_box_text',"TEXT          DEFAULT NULL COMMENT '内盒文字'");
CALL _i9_sync_col('customer','inner_box_text',"TEXT","TEXT          DEFAULT NULL COMMENT '内盒文字'");
CALL _i9_add_col('customer','customer_remark',"TEXT          DEFAULT NULL COMMENT '客户备注'");
CALL _i9_sync_col('customer','customer_remark',"TEXT","TEXT          DEFAULT NULL COMMENT '客户备注'");
CALL _i9_add_col('customer','legal_name',"VARCHAR(200)  DEFAULT NULL COMMENT '英文全称（单据抬头，#76）'");
CALL _i9_sync_col('customer','legal_name',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL COMMENT '英文全称（单据抬头，#76）'");
CALL _i9_add_col('customer','legal_address',"TEXT          DEFAULT NULL COMMENT '英文正式地址（多行，单据用，#76）'");
CALL _i9_sync_col('customer','legal_address',"TEXT","TEXT          DEFAULT NULL COMMENT '英文正式地址（多行，单据用，#76）'");
CALL _i9_add_col('customer','tax_id',"VARCHAR(100)  DEFAULT NULL COMMENT '税号（CNPJ/RUT/CUIT 等原样填，#76）'");
CALL _i9_sync_col('customer','tax_id',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '税号（CNPJ/RUT/CUIT 等原样填，#76）'");
CALL _i9_add_col('customer','consignee',"TEXT          DEFAULT NULL COMMENT 'CONSIGNEE 收货人（多行，#76）'");
CALL _i9_sync_col('customer','consignee',"TEXT","TEXT          DEFAULT NULL COMMENT 'CONSIGNEE 收货人（多行，#76）'");
CALL _i9_add_col('customer','notify_party',"TEXT          DEFAULT NULL COMMENT 'NOTIFY PARTY 通知方（多行，#76）'");
CALL _i9_sync_col('customer','notify_party',"TEXT","TEXT          DEFAULT NULL COMMENT 'NOTIFY PARTY 通知方（多行，#76）'");
CALL _i9_add_col('customer','po_mapping',"JSON          DEFAULT NULL COMMENT '客人 PO 列对应（导入时记住，#76）'");
CALL _i9_sync_col('customer','po_mapping',"JSON","JSON          DEFAULT NULL COMMENT '客人 PO 列对应（导入时记住，#76）'");
CALL _i9_add_col('customer','currency',"VARCHAR(5)    NOT NULL DEFAULT 'USD' COMMENT '主结算币种'");
CALL _i9_sync_col('customer','currency',"VARCHAR(5)","VARCHAR(5)    NOT NULL DEFAULT 'USD' COMMENT '主结算币种'");
CALL _i9_add_col('customer','status',"TINYINT       NOT NULL DEFAULT 1");
CALL _i9_sync_col('customer','status',"TINYINT","TINYINT       NOT NULL DEFAULT 1");
CALL _i9_add_col('customer','commission_rate',"DECIMAL(5,2) DEFAULT NULL COMMENT '中间商默认佣金率%(建单带出,P3#36)'");
CALL _i9_sync_col('customer','commission_rate',"DECIMAL(5,2)","DECIMAL(5,2) DEFAULT NULL COMMENT '中间商默认佣金率%(建单带出,P3#36)'");
CALL _i9_add_col('customer','remark',"TEXT          DEFAULT NULL");
CALL _i9_sync_col('customer','remark',"TEXT","TEXT          DEFAULT NULL");
CALL _i9_add_col('customer','created_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('customer','created_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('customer','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('customer','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('customer','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('customer','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_add_col('customer','deleted',"TINYINT       NOT NULL DEFAULT 0");
CALL _i9_sync_col('customer','deleted',"TINYINT","TINYINT       NOT NULL DEFAULT 0");

-- customer_contact
CALL _i9_add_col('customer_contact','customer_id',"BIGINT       NOT NULL");
CALL _i9_sync_col('customer_contact','customer_id',"BIGINT","BIGINT       NOT NULL");
CALL _i9_add_col('customer_contact','sort_order',"INT          NOT NULL DEFAULT 0");
CALL _i9_sync_col('customer_contact','sort_order',"INT","INT          NOT NULL DEFAULT 0");
CALL _i9_add_col('customer_contact','name',"VARCHAR(50)  DEFAULT NULL");
CALL _i9_sync_col('customer_contact','name',"VARCHAR(50)","VARCHAR(50)  DEFAULT NULL");
CALL _i9_add_col('customer_contact','department',"VARCHAR(50)  DEFAULT NULL");
CALL _i9_sync_col('customer_contact','department',"VARCHAR(50)","VARCHAR(50)  DEFAULT NULL");
CALL _i9_add_col('customer_contact','gender',"VARCHAR(2)   DEFAULT NULL COMMENT 'M/F'");
CALL _i9_sync_col('customer_contact','gender',"VARCHAR(2)","VARCHAR(2)   DEFAULT NULL COMMENT 'M/F'");
CALL _i9_add_col('customer_contact','title',"VARCHAR(50)  DEFAULT NULL");
CALL _i9_sync_col('customer_contact','title',"VARCHAR(50)","VARCHAR(50)  DEFAULT NULL");
CALL _i9_add_col('customer_contact','phone',"VARCHAR(30)  DEFAULT NULL");
CALL _i9_sync_col('customer_contact','phone',"VARCHAR(30)","VARCHAR(30)  DEFAULT NULL");
CALL _i9_add_col('customer_contact','mobile',"VARCHAR(30)  DEFAULT NULL");
CALL _i9_sync_col('customer_contact','mobile',"VARCHAR(30)","VARCHAR(30)  DEFAULT NULL");
CALL _i9_add_col('customer_contact','mobile1',"VARCHAR(30)  DEFAULT NULL");
CALL _i9_sync_col('customer_contact','mobile1',"VARCHAR(30)","VARCHAR(30)  DEFAULT NULL");
CALL _i9_add_col('customer_contact','mobile2',"VARCHAR(30)  DEFAULT NULL");
CALL _i9_sync_col('customer_contact','mobile2',"VARCHAR(30)","VARCHAR(30)  DEFAULT NULL");
CALL _i9_add_col('customer_contact','email',"VARCHAR(100) DEFAULT NULL");
CALL _i9_sync_col('customer_contact','email',"VARCHAR(100)","VARCHAR(100) DEFAULT NULL");
CALL _i9_add_col('customer_contact','remark',"VARCHAR(200) DEFAULT NULL");
CALL _i9_sync_col('customer_contact','remark',"VARCHAR(200)","VARCHAR(200) DEFAULT NULL");

-- customer_bank
CALL _i9_add_col('customer_bank','customer_id',"BIGINT       NOT NULL");
CALL _i9_sync_col('customer_bank','customer_id',"BIGINT","BIGINT       NOT NULL");
CALL _i9_add_col('customer_bank','sort_order',"INT          NOT NULL DEFAULT 0");
CALL _i9_sync_col('customer_bank','sort_order',"INT","INT          NOT NULL DEFAULT 0");
CALL _i9_add_col('customer_bank','account_name',"VARCHAR(100) DEFAULT NULL COMMENT '开户名称（自动=客户名称）'");
CALL _i9_sync_col('customer_bank','account_name',"VARCHAR(100)","VARCHAR(100) DEFAULT NULL COMMENT '开户名称（自动=客户名称）'");
CALL _i9_add_col('customer_bank','bank_name',"VARCHAR(100) DEFAULT NULL");
CALL _i9_sync_col('customer_bank','bank_name',"VARCHAR(100)","VARCHAR(100) DEFAULT NULL");
CALL _i9_add_col('customer_bank','bank_account',"VARCHAR(40)  DEFAULT NULL");
CALL _i9_sync_col('customer_bank','bank_account',"VARCHAR(40)","VARCHAR(40)  DEFAULT NULL");
CALL _i9_add_col('customer_bank','bank_address',"VARCHAR(200) DEFAULT NULL");
CALL _i9_sync_col('customer_bank','bank_address',"VARCHAR(200)","VARCHAR(200) DEFAULT NULL");
CALL _i9_add_col('customer_bank','currency',"VARCHAR(20)  DEFAULT NULL");
CALL _i9_sync_col('customer_bank','currency',"VARCHAR(20)","VARCHAR(20)  DEFAULT NULL");
CALL _i9_add_col('customer_bank','swift_code',"VARCHAR(20)  DEFAULT NULL");
CALL _i9_sync_col('customer_bank','swift_code',"VARCHAR(20)","VARCHAR(20)  DEFAULT NULL");
CALL _i9_add_col('customer_bank','remark',"VARCHAR(200) DEFAULT NULL");
CALL _i9_sync_col('customer_bank','remark',"VARCHAR(200)","VARCHAR(200) DEFAULT NULL");

-- customer_express
CALL _i9_add_col('customer_express','customer_id',"BIGINT       NOT NULL");
CALL _i9_sync_col('customer_express','customer_id',"BIGINT","BIGINT       NOT NULL");
CALL _i9_add_col('customer_express','sort_order',"INT          NOT NULL DEFAULT 0");
CALL _i9_sync_col('customer_express','sort_order',"INT","INT          NOT NULL DEFAULT 0");
CALL _i9_add_col('customer_express','company',"VARCHAR(100) DEFAULT NULL COMMENT '快件公司（来自工厂资料）'");
CALL _i9_sync_col('customer_express','company',"VARCHAR(100)","VARCHAR(100) DEFAULT NULL COMMENT '快件公司（来自工厂资料）'");
CALL _i9_add_col('customer_express','account',"VARCHAR(50)  DEFAULT NULL");
CALL _i9_sync_col('customer_express','account',"VARCHAR(50)","VARCHAR(50)  DEFAULT NULL");
CALL _i9_add_col('customer_express','pay_method',"VARCHAR(10)  DEFAULT NULL COMMENT '到付/预付'");
CALL _i9_sync_col('customer_express','pay_method',"VARCHAR(10)","VARCHAR(10)  DEFAULT NULL COMMENT '到付/预付'");
CALL _i9_add_col('customer_express','remark',"VARCHAR(200) DEFAULT NULL");
CALL _i9_sync_col('customer_express','remark',"VARCHAR(200)","VARCHAR(200) DEFAULT NULL");

-- customer_grant
CALL _i9_add_col('customer_grant','customer_id',"BIGINT   NOT NULL");
CALL _i9_sync_col('customer_grant','customer_id',"BIGINT","BIGINT   NOT NULL");
CALL _i9_add_col('customer_grant','user_id',"BIGINT   NOT NULL COMMENT '被授权用户'");
CALL _i9_sync_col('customer_grant','user_id',"BIGINT","BIGINT   NOT NULL COMMENT '被授权用户'");
CALL _i9_add_col('customer_grant','can_edit',"TINYINT  NOT NULL DEFAULT 0 COMMENT '0=仅查看 1=可修改'");
CALL _i9_sync_col('customer_grant','can_edit',"TINYINT","TINYINT  NOT NULL DEFAULT 0 COMMENT '0=仅查看 1=可修改'");
CALL _i9_add_col('customer_grant','expire_at',"DATE     DEFAULT NULL COMMENT '有效期至(过期授权自动失效,空=永久)'");
CALL _i9_sync_col('customer_grant','expire_at',"DATE","DATE     DEFAULT NULL COMMENT '有效期至(过期授权自动失效,空=永久)'");
CALL _i9_add_col('customer_grant','remark',"VARCHAR(200) DEFAULT NULL COMMENT '授权备注'");
CALL _i9_sync_col('customer_grant','remark',"VARCHAR(200)","VARCHAR(200) DEFAULT NULL COMMENT '授权备注'");
CALL _i9_add_col('customer_grant','created_by',"BIGINT   DEFAULT NULL COMMENT '授权人(管理员)'");
CALL _i9_sync_col('customer_grant','created_by',"BIGINT","BIGINT   DEFAULT NULL COMMENT '授权人(管理员)'");
CALL _i9_add_col('customer_grant','created_at',"DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('customer_grant','created_at',"DATETIME","DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- sample_garment
CALL _i9_add_col('sample_garment','sample_no',"VARCHAR(30)   NOT NULL COMMENT 'S-YYYYMMDD-001'");
CALL _i9_sync_col('sample_garment','sample_no',"VARCHAR(30)","VARCHAR(30)   NOT NULL COMMENT 'S-YYYYMMDD-001'");
CALL _i9_add_col('sample_garment','categories',"VARCHAR(100)  DEFAULT NULL COMMENT '样衣类别(7类多选,逗号分隔)'");
CALL _i9_sync_col('sample_garment','categories',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '样衣类别(7类多选,逗号分隔)'");
CALL _i9_add_col('sample_garment','customer_id',"BIGINT        NOT NULL COMMENT '中间商客户ID'");
CALL _i9_sync_col('sample_garment','customer_id',"BIGINT","BIGINT        NOT NULL COMMENT '中间商客户ID'");
CALL _i9_add_col('sample_garment','middleman_name',"VARCHAR(100)  DEFAULT NULL COMMENT '中间商名称(自动)'");
CALL _i9_sync_col('sample_garment','middleman_name',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '中间商名称(自动)'");
CALL _i9_add_col('sample_garment','style_no',"VARCHAR(100)  NOT NULL COMMENT '客户款号(必填)'");
CALL _i9_sync_col('sample_garment','style_no',"VARCHAR(100)","VARCHAR(100)  NOT NULL COMMENT '客户款号(必填)'");
CALL _i9_add_col('sample_garment','sample_size',"VARCHAR(100)  DEFAULT NULL COMMENT '样衣尺码(如 38码 / S/M/L)'");
CALL _i9_sync_col('sample_garment','sample_size',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '样衣尺码(如 38码 / S/M/L)'");
CALL _i9_add_col('sample_garment','sample_qty',"INT           DEFAULT NULL COMMENT '样衣数量(件)'");
CALL _i9_sync_col('sample_garment','sample_qty',"INT","INT           DEFAULT NULL COMMENT '样衣数量(件)'");
CALL _i9_add_col('sample_garment','buyer_id',"BIGINT        DEFAULT NULL COMMENT '关联最终买家'");
CALL _i9_sync_col('sample_garment','buyer_id',"BIGINT","BIGINT        DEFAULT NULL COMMENT '关联最终买家'");
CALL _i9_add_col('sample_garment','buyer_name',"VARCHAR(100)  DEFAULT NULL");
CALL _i9_sync_col('sample_garment','buyer_name',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL");
CALL _i9_add_col('sample_garment','buyer_no',"VARCHAR(30)   DEFAULT NULL COMMENT '买家编号(自动)'");
CALL _i9_sync_col('sample_garment','buyer_no',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '买家编号(自动)'");
CALL _i9_add_col('sample_garment','patternmaker_id',"BIGINT        DEFAULT NULL COMMENT '制版师'");
CALL _i9_sync_col('sample_garment','patternmaker_id',"BIGINT","BIGINT        DEFAULT NULL COMMENT '制版师'");
CALL _i9_add_col('sample_garment','patternmaker_name',"VARCHAR(50)  DEFAULT NULL");
CALL _i9_sync_col('sample_garment','patternmaker_name',"VARCHAR(50)","VARCHAR(50)  DEFAULT NULL");
CALL _i9_add_col('sample_garment','maker',"VARCHAR(50)   DEFAULT NULL COMMENT '制单人员'");
CALL _i9_sync_col('sample_garment','maker',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '制单人员'");
CALL _i9_add_col('sample_garment','make_date',"DATE          DEFAULT NULL COMMENT '制单日期'");
CALL _i9_sync_col('sample_garment','make_date',"DATE","DATE          DEFAULT NULL COMMENT '制单日期'");
CALL _i9_add_col('sample_garment','ship_sample_date',"DATE          DEFAULT NULL COMMENT '寄样日期'");
CALL _i9_sync_col('sample_garment','ship_sample_date',"DATE","DATE          DEFAULT NULL COMMENT '寄样日期'");
CALL _i9_add_col('sample_garment','recipient',"VARCHAR(50)   DEFAULT NULL COMMENT '收件人'");
CALL _i9_sync_col('sample_garment','recipient',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '收件人'");
CALL _i9_add_col('sample_garment','file_location',"VARCHAR(200)  DEFAULT NULL COMMENT '文件位置'");
CALL _i9_sync_col('sample_garment','file_location',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL COMMENT '文件位置'");
CALL _i9_add_col('sample_garment','garment_remark',"TEXT          DEFAULT NULL COMMENT '成衣备注'");
CALL _i9_sync_col('sample_garment','garment_remark',"TEXT","TEXT          DEFAULT NULL COMMENT '成衣备注'");
CALL _i9_add_col('sample_garment','image1',"VARCHAR(1000) DEFAULT NULL COMMENT '图片槽1(多图片/PDF/Excel,逗号分隔;下游取首图继承)'");
CALL _i9_sync_col('sample_garment','image1',"VARCHAR(1000)","VARCHAR(1000) DEFAULT NULL COMMENT '图片槽1(多图片/PDF/Excel,逗号分隔;下游取首图继承)'");
CALL _i9_add_col('sample_garment','image2',"VARCHAR(1000) DEFAULT NULL COMMENT '图片槽2(多图片/PDF/Excel,逗号分隔;下游取首图继承)'");
CALL _i9_sync_col('sample_garment','image2',"VARCHAR(1000)","VARCHAR(1000) DEFAULT NULL COMMENT '图片槽2(多图片/PDF/Excel,逗号分隔;下游取首图继承)'");
CALL _i9_add_col('sample_garment','image3',"VARCHAR(1000) DEFAULT NULL COMMENT '图片槽3(多图片/PDF/Excel,逗号分隔)'");
CALL _i9_sync_col('sample_garment','image3',"VARCHAR(1000)","VARCHAR(1000) DEFAULT NULL COMMENT '图片槽3(多图片/PDF/Excel,逗号分隔)'");
CALL _i9_add_col('sample_garment','material_ship_no',"VARCHAR(50)  DEFAULT NULL COMMENT '材料寄出单号(触发推送版师)'");
CALL _i9_sync_col('sample_garment','material_ship_no',"VARCHAR(50)","VARCHAR(50)  DEFAULT NULL COMMENT '材料寄出单号(触发推送版师)'");
CALL _i9_add_col('sample_garment','material_ship_date',"DATE         DEFAULT NULL COMMENT '材料寄出日期(自动)'");
CALL _i9_sync_col('sample_garment','material_ship_date',"DATE","DATE         DEFAULT NULL COMMENT '材料寄出日期(自动)'");
CALL _i9_add_col('sample_garment','return_no',"VARCHAR(50)   DEFAULT NULL COMMENT '寄回快递单号(版师)'");
CALL _i9_sync_col('sample_garment','return_no',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '寄回快递单号(版师)'");
CALL _i9_add_col('sample_garment','return_date',"DATE          DEFAULT NULL COMMENT '寄回日期(自动)'");
CALL _i9_sync_col('sample_garment','return_date',"DATE","DATE          DEFAULT NULL COMMENT '寄回日期(自动)'");
CALL _i9_add_col('sample_garment','feedback_attachments',"VARCHAR(500) DEFAULT NULL COMMENT '样衣意见附件(客户反馈图/PDF,多文件逗号分隔)'");
CALL _i9_sync_col('sample_garment','feedback_attachments',"VARCHAR(500)","VARCHAR(500) DEFAULT NULL COMMENT '样衣意见附件(客户反馈图/PDF,多文件逗号分隔)'");
CALL _i9_add_col('sample_garment','piece_count',"INT           DEFAULT NULL COMMENT '件数(版师)'");
CALL _i9_sync_col('sample_garment','piece_count',"INT","INT           DEFAULT NULL COMMENT '件数(版师)'");
CALL _i9_add_col('sample_garment','labor_unit_price',"DECIMAL(12,2) DEFAULT NULL COMMENT '版师工时单价CNY'");
CALL _i9_sync_col('sample_garment','labor_unit_price',"DECIMAL(12,2)","DECIMAL(12,2) DEFAULT NULL COMMENT '版师工时单价CNY'");
CALL _i9_add_col('sample_garment','labor_amount',"DECIMAL(14,2) DEFAULT NULL COMMENT '工时金额CNY=件数×单价'");
CALL _i9_sync_col('sample_garment','labor_amount',"DECIMAL(14,2)","DECIMAL(14,2) DEFAULT NULL COMMENT '工时金额CNY=件数×单价'");
CALL _i9_add_col('sample_garment','status',"ENUM('PENDING','SAMPLING','SHIPPED','RETURNED','RECONCILED','DONE','ORDERED','ABANDONED') NOT NULL DEFAULT 'PENDING'");
CALL _i9_sync_col('sample_garment','status',"ENUM('PENDING','SAMPLING','SHIPPED','RETURNED','RECONCILED','DONE','ORDERED','ABANDONED')","ENUM('PENDING','SAMPLING','SHIPPED','RETURNED','RECONCILED','DONE','ORDERED','ABANDONED') NOT NULL DEFAULT 'PENDING'");
CALL _i9_add_col('sample_garment','version',"INT           NOT NULL DEFAULT 1");
CALL _i9_sync_col('sample_garment','version',"INT","INT           NOT NULL DEFAULT 1");
CALL _i9_add_col('sample_garment','created_by',"BIGINT        NOT NULL");
CALL _i9_sync_col('sample_garment','created_by',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('sample_garment','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('sample_garment','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('sample_garment','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('sample_garment','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_add_col('sample_garment','deleted',"TINYINT       NOT NULL DEFAULT 0");
CALL _i9_sync_col('sample_garment','deleted',"TINYINT","TINYINT       NOT NULL DEFAULT 0");
CALL _i9_add_col('sample_garment','company_id',"BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");
CALL _i9_sync_col('sample_garment','company_id',"BIGINT","BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");

-- sample_quote_source
CALL _i9_add_col('sample_quote_source','company_id',"BIGINT NOT NULL");
CALL _i9_sync_col('sample_quote_source','company_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('sample_quote_source','quote_id',"BIGINT NOT NULL");
CALL _i9_sync_col('sample_quote_source','quote_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('sample_quote_source','sample_id',"BIGINT NOT NULL");
CALL _i9_sync_col('sample_quote_source','sample_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('sample_quote_source','created_sample',"TINYINT NOT NULL DEFAULT 1 COMMENT '1 本次生成样衣，0 沿用原样衣'");
CALL _i9_sync_col('sample_quote_source','created_sample',"TINYINT","TINYINT NOT NULL DEFAULT 1 COMMENT '1 本次生成样衣，0 沿用原样衣'");

-- sample_material
CALL _i9_add_col('sample_material','sample_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('sample_material','sample_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('sample_material','sort_order',"INT           NOT NULL DEFAULT 0");
CALL _i9_sync_col('sample_material','sort_order',"INT","INT           NOT NULL DEFAULT 0");
CALL _i9_add_col('sample_material','arrange_date',"DATE          DEFAULT NULL COMMENT '安排日期'");
CALL _i9_sync_col('sample_material','arrange_date',"DATE","DATE          DEFAULT NULL COMMENT '安排日期'");
CALL _i9_add_col('sample_material','item_name',"VARCHAR(100)  DEFAULT NULL COMMENT '品名'");
CALL _i9_sync_col('sample_material','item_name',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '品名'");
CALL _i9_add_col('sample_material','width',"VARCHAR(30)   DEFAULT NULL COMMENT '门幅'");
CALL _i9_sync_col('sample_material','width',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '门幅'");
CALL _i9_add_col('sample_material','colors',"VARCHAR(200)  DEFAULT NULL COMMENT '颜色(动态多列,逗号分隔)'");
CALL _i9_sync_col('sample_material','colors',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL COMMENT '颜色(动态多列,逗号分隔)'");
CALL _i9_add_col('sample_material','part',"VARCHAR(200)  DEFAULT NULL COMMENT '部位(多部位拼接可长)'");
CALL _i9_sync_col('sample_material','part',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL COMMENT '部位(多部位拼接可长)'");
CALL _i9_add_col('sample_material','composition',"VARCHAR(100)  DEFAULT NULL COMMENT '成份'");
CALL _i9_sync_col('sample_material','composition',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '成份'");
CALL _i9_add_col('sample_material','code_band',"VARCHAR(50)   DEFAULT NULL COMMENT '码带'");
CALL _i9_sync_col('sample_material','code_band',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '码带'");
CALL _i9_add_col('sample_material','zipper_length',"VARCHAR(30)   DEFAULT NULL COMMENT '拉链长度(版师)'");
CALL _i9_sync_col('sample_material','zipper_length',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '拉链长度(版师)'");
CALL _i9_add_col('sample_material','zipper_teeth',"VARCHAR(50)   DEFAULT NULL COMMENT '拉齿(如\"配色\")'");
CALL _i9_sync_col('sample_material','zipper_teeth',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '拉齿(如\"配色\")'");
CALL _i9_add_col('sample_material','puller',"VARCHAR(50)   DEFAULT NULL COMMENT '拉头'");
CALL _i9_sync_col('sample_material','puller',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '拉头'");
CALL _i9_add_col('sample_material','unit',"VARCHAR(20)   DEFAULT NULL COMMENT '计量单位'");
CALL _i9_sync_col('sample_material','unit',"VARCHAR(20)","VARCHAR(20)   DEFAULT NULL COMMENT '计量单位'");
CALL _i9_add_col('sample_material','qty',"DECIMAL(15,4) DEFAULT NULL COMMENT '数量'");
CALL _i9_sync_col('sample_material','qty',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '数量'");
CALL _i9_add_col('sample_material','gram_weight',"VARCHAR(30)   DEFAULT NULL COMMENT '克重(如350gsm)'");
CALL _i9_sync_col('sample_material','gram_weight',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '克重(如350gsm)'");
CALL _i9_add_col('sample_material','size',"VARCHAR(50)   DEFAULT NULL COMMENT '尺寸(长×宽)'");
CALL _i9_sync_col('sample_material','size',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '尺寸(长×宽)'");
CALL _i9_add_col('sample_material','ref_price',"DECIMAL(15,4) DEFAULT NULL COMMENT '参考价格'");
CALL _i9_sync_col('sample_material','ref_price',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '参考价格'");
CALL _i9_add_col('sample_material','actual_usage',"DECIMAL(12,4) DEFAULT NULL COMMENT '实际耗用(版师)'");
CALL _i9_sync_col('sample_material','actual_usage',"DECIMAL(12,4)","DECIMAL(12,4) DEFAULT NULL COMMENT '实际耗用(版师)'");
CALL _i9_add_col('sample_material','supplier_id',"BIGINT        DEFAULT NULL COMMENT '供应商编号'");
CALL _i9_sync_col('sample_material','supplier_id',"BIGINT","BIGINT        DEFAULT NULL COMMENT '供应商编号'");
CALL _i9_add_col('sample_material','supplier_name',"VARCHAR(100)  DEFAULT NULL COMMENT '供应商名称(自动)'");
CALL _i9_sync_col('sample_material','supplier_name',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '供应商名称(自动)'");
CALL _i9_add_col('sample_material','image',"VARCHAR(255)  DEFAULT NULL");
CALL _i9_sync_col('sample_material','image',"VARCHAR(255)","VARCHAR(255)  DEFAULT NULL");
CALL _i9_add_col('sample_material','remark',"VARCHAR(200)  DEFAULT NULL");
CALL _i9_sync_col('sample_material','remark',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL");

-- sample_ship_round
CALL _i9_add_col('sample_ship_round','sample_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('sample_ship_round','sample_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('sample_ship_round','sort_order',"INT           NOT NULL DEFAULT 0");
CALL _i9_sync_col('sample_ship_round','sort_order',"INT","INT           NOT NULL DEFAULT 0");
CALL _i9_add_col('sample_ship_round','round_no',"INT           DEFAULT NULL COMMENT '轮次'");
CALL _i9_sync_col('sample_ship_round','round_no',"INT","INT           DEFAULT NULL COMMENT '轮次'");
CALL _i9_add_col('sample_ship_round','size',"VARCHAR(50)   DEFAULT NULL COMMENT '样衣尺码'");
CALL _i9_sync_col('sample_ship_round','size',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '样衣尺码'");
CALL _i9_add_col('sample_ship_round','qty',"INT           DEFAULT NULL COMMENT '数量(件)'");
CALL _i9_sync_col('sample_ship_round','qty',"INT","INT           DEFAULT NULL COMMENT '数量(件)'");
CALL _i9_add_col('sample_ship_round','ship_date',"DATE          DEFAULT NULL COMMENT '寄样日期(业务)'");
CALL _i9_sync_col('sample_ship_round','ship_date',"DATE","DATE          DEFAULT NULL COMMENT '寄样日期(业务)'");
CALL _i9_add_col('sample_ship_round','ship_no',"VARCHAR(50)   DEFAULT NULL COMMENT '寄样单号(业务)'");
CALL _i9_sync_col('sample_ship_round','ship_no',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '寄样单号(业务)'");
CALL _i9_add_col('sample_ship_round','return_date',"DATE          DEFAULT NULL COMMENT '寄回日期(版师)'");
CALL _i9_sync_col('sample_ship_round','return_date',"DATE","DATE          DEFAULT NULL COMMENT '寄回日期(版师)'");
CALL _i9_add_col('sample_ship_round','labor_unit_price',"DECIMAL(12,2) DEFAULT NULL COMMENT '工价单价(版师)'");
CALL _i9_sync_col('sample_ship_round','labor_unit_price',"DECIMAL(12,2)","DECIMAL(12,2) DEFAULT NULL COMMENT '工价单价(版师)'");
CALL _i9_add_col('sample_ship_round','labor_amount',"DECIMAL(14,2) DEFAULT NULL COMMENT '工价金额=数量×单价'");
CALL _i9_sync_col('sample_ship_round','labor_amount',"DECIMAL(14,2)","DECIMAL(14,2) DEFAULT NULL COMMENT '工价金额=数量×单价'");
CALL _i9_add_col('sample_ship_round','remark',"VARCHAR(200)  DEFAULT NULL");
CALL _i9_sync_col('sample_ship_round','remark',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL");

-- sample_version
CALL _i9_add_col('sample_version','sample_id',"BIGINT       NOT NULL");
CALL _i9_sync_col('sample_version','sample_id',"BIGINT","BIGINT       NOT NULL");
CALL _i9_add_col('sample_version','version',"INT          NOT NULL COMMENT '版次号'");
CALL _i9_sync_col('sample_version','version',"INT","INT          NOT NULL COMMENT '版次号'");
CALL _i9_add_col('sample_version','action',"VARCHAR(40)  NOT NULL COMMENT 'PUSH/PATTERNMAKER_SAVE/SHIP/COMPLETE/COPY'");
CALL _i9_sync_col('sample_version','action',"VARCHAR(40)","VARCHAR(40)  NOT NULL COMMENT 'PUSH/PATTERNMAKER_SAVE/SHIP/COMPLETE/COPY'");
CALL _i9_add_col('sample_version','operator_id',"BIGINT       NOT NULL COMMENT '操作人'");
CALL _i9_sync_col('sample_version','operator_id',"BIGINT","BIGINT       NOT NULL COMMENT '操作人'");
CALL _i9_add_col('sample_version','remark',"TEXT         DEFAULT NULL");
CALL _i9_sync_col('sample_version','remark',"TEXT","TEXT         DEFAULT NULL");
CALL _i9_add_col('sample_version','attachments',"JSON         DEFAULT NULL");
CALL _i9_sync_col('sample_version','attachments',"JSON","JSON         DEFAULT NULL");
CALL _i9_add_col('sample_version','created_at',"DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('sample_version','created_at',"DATETIME","DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- quote_user_hidden
CALL _i9_add_col('quote_user_hidden','quote_id',"BIGINT NOT NULL");
CALL _i9_sync_col('quote_user_hidden','quote_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('quote_user_hidden','company_id',"BIGINT NOT NULL");
CALL _i9_sync_col('quote_user_hidden','company_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('quote_user_hidden','user_id',"BIGINT NOT NULL");
CALL _i9_sync_col('quote_user_hidden','user_id',"BIGINT","BIGINT NOT NULL");

-- quotation
CALL _i9_add_col('quotation','quote_no',"VARCHAR(20)    NOT NULL COMMENT 'Q-YYYYMMDD-001'");
CALL _i9_sync_col('quotation','quote_no',"VARCHAR(20)","VARCHAR(20)    NOT NULL COMMENT 'Q-YYYYMMDD-001'");
CALL _i9_add_col('quotation','inquiry_date',"DATE           DEFAULT NULL COMMENT '询价日期'");
CALL _i9_sync_col('quotation','inquiry_date',"DATE","DATE           DEFAULT NULL COMMENT '询价日期'");
CALL _i9_add_col('quotation','sample_id',"BIGINT         DEFAULT NULL COMMENT '关联样衣'");
CALL _i9_sync_col('quotation','sample_id',"BIGINT","BIGINT         DEFAULT NULL COMMENT '关联样衣'");
CALL _i9_add_col('quotation','sample_no',"VARCHAR(30)    DEFAULT NULL");
CALL _i9_sync_col('quotation','sample_no',"VARCHAR(30)","VARCHAR(30)    DEFAULT NULL");
CALL _i9_add_col('quotation','customer_id',"BIGINT         NOT NULL COMMENT '中间商客户ID'");
CALL _i9_sync_col('quotation','customer_id',"BIGINT","BIGINT         NOT NULL COMMENT '中间商客户ID'");
CALL _i9_add_col('quotation','middleman_name',"VARCHAR(100)   DEFAULT NULL COMMENT '中间商名称(自动)'");
CALL _i9_sync_col('quotation','middleman_name',"VARCHAR(100)","VARCHAR(100)   DEFAULT NULL COMMENT '中间商名称(自动)'");
CALL _i9_add_col('quotation','buyer_id',"BIGINT         DEFAULT NULL COMMENT '最终买家'");
CALL _i9_sync_col('quotation','buyer_id',"BIGINT","BIGINT         DEFAULT NULL COMMENT '最终买家'");
CALL _i9_add_col('quotation','buyer_name',"VARCHAR(100)   DEFAULT NULL");
CALL _i9_sync_col('quotation','buyer_name',"VARCHAR(100)","VARCHAR(100)   DEFAULT NULL");
CALL _i9_add_col('quotation','buyer_no',"VARCHAR(30)    DEFAULT NULL COMMENT '买家编号(自动)'");
CALL _i9_sync_col('quotation','buyer_no',"VARCHAR(30)","VARCHAR(30)    DEFAULT NULL COMMENT '买家编号(自动)'");
CALL _i9_add_col('quotation','style_no',"VARCHAR(100)   DEFAULT NULL COMMENT '客户款号'");
CALL _i9_sync_col('quotation','style_no',"VARCHAR(100)","VARCHAR(100)   DEFAULT NULL COMMENT '客户款号'");
CALL _i9_add_col('quotation','middleman_contact',"VARCHAR(50)   DEFAULT NULL COMMENT '中间商联系人'");
CALL _i9_sync_col('quotation','middleman_contact',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '中间商联系人'");
CALL _i9_add_col('quotation','settlement_category',"VARCHAR(30) DEFAULT NULL COMMENT '结算类别(自动)'");
CALL _i9_sync_col('quotation','settlement_category',"VARCHAR(30)","VARCHAR(30) DEFAULT NULL COMMENT '结算类别(自动)'");
CALL _i9_add_col('quotation','currency',"VARCHAR(5)     NOT NULL DEFAULT 'USD' COMMENT '外销币种'");
CALL _i9_sync_col('quotation','currency',"VARCHAR(5)","VARCHAR(5)     NOT NULL DEFAULT 'USD' COMMENT '外销币种'");
CALL _i9_add_col('quotation','exchange_rate',"DECIMAL(12,4)  NOT NULL DEFAULT 1 COMMENT '汇率'");
CALL _i9_sync_col('quotation','exchange_rate',"DECIMAL(12,4)","DECIMAL(12,4)  NOT NULL DEFAULT 1 COMMENT '汇率'");
CALL _i9_add_col('quotation','trade_country',"VARCHAR(50)    DEFAULT NULL COMMENT '贸易国别'");
CALL _i9_sync_col('quotation','trade_country',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '贸易国别'");
CALL _i9_add_col('quotation','settlement_method',"VARCHAR(50)   DEFAULT NULL COMMENT '结汇方式'");
CALL _i9_sync_col('quotation','settlement_method',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '结汇方式'");
CALL _i9_add_col('quotation','price_terms',"VARCHAR(50)    DEFAULT NULL COMMENT '价格条款'");
CALL _i9_sync_col('quotation','price_terms',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '价格条款'");
CALL _i9_add_col('quotation','salesperson',"VARCHAR(50)    DEFAULT NULL COMMENT '外销员'");
CALL _i9_sync_col('quotation','salesperson',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '外销员'");
CALL _i9_add_col('quotation','profit_rate',"DECIMAL(6,2)   NOT NULL DEFAULT 0 COMMENT '利润率%'");
CALL _i9_sync_col('quotation','profit_rate',"DECIMAL(6,2)","DECIMAL(6,2)   NOT NULL DEFAULT 0 COMMENT '利润率%'");
CALL _i9_add_col('quotation','quote_qty',"INT            DEFAULT NULL COMMENT '报价数量'");
CALL _i9_sync_col('quotation','quote_qty',"INT","INT            DEFAULT NULL COMMENT '报价数量'");
CALL _i9_add_col('quotation','image1',"VARCHAR(255)   DEFAULT NULL");
CALL _i9_sync_col('quotation','image1',"VARCHAR(255)","VARCHAR(255)   DEFAULT NULL");
CALL _i9_add_col('quotation','image2',"VARCHAR(255)   DEFAULT NULL");
CALL _i9_sync_col('quotation','image2',"VARCHAR(255)","VARCHAR(255)   DEFAULT NULL");
CALL _i9_add_col('quotation','attachments',"TEXT           DEFAULT NULL COMMENT '附件资料(PDF等,逗号分隔多份;只存档,不进打印/导出;10-01 #161/#162)'");
CALL _i9_sync_col('quotation','attachments',"TEXT","TEXT           DEFAULT NULL COMMENT '附件资料(PDF等,逗号分隔多份;只存档,不进打印/导出;10-01 #161/#162)'");
CALL _i9_add_col('quotation','rmb_total',"DECIMAL(16,2)  DEFAULT NULL COMMENT '报价人民币价格(含利润率)'");
CALL _i9_sync_col('quotation','rmb_total',"DECIMAL(16,2)","DECIMAL(16,2)  DEFAULT NULL COMMENT '报价人民币价格(含利润率)'");
CALL _i9_add_col('quotation','usd_total',"DECIMAL(16,2)  DEFAULT NULL COMMENT '报价美元价格'");
CALL _i9_sync_col('quotation','usd_total',"DECIMAL(16,2)","DECIMAL(16,2)  DEFAULT NULL COMMENT '报价美元价格'");
CALL _i9_add_col('quotation','total_remark',"TEXT           DEFAULT NULL COMMENT '备注说明'");
CALL _i9_sync_col('quotation','total_remark',"TEXT","TEXT           DEFAULT NULL COMMENT '备注说明'");
CALL _i9_add_col('quotation','status',"ENUM('DRAFT','QUOTED','ADJUSTING','ORDERED','VOID') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_sync_col('quotation','status',"ENUM('DRAFT','QUOTED','ADJUSTING','ORDERED','VOID')","ENUM('DRAFT','QUOTED','ADJUSTING','ORDERED','VOID') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_add_col('quotation','approval_status',"ENUM('NONE','PENDING','APPROVED') NOT NULL DEFAULT 'NONE' COMMENT '金额阈值审批'");
CALL _i9_sync_col('quotation','approval_status',"ENUM('NONE','PENDING','APPROVED')","ENUM('NONE','PENDING','APPROVED') NOT NULL DEFAULT 'NONE' COMMENT '金额阈值审批'");
CALL _i9_add_col('quotation','approved_by',"BIGINT       DEFAULT NULL");
CALL _i9_sync_col('quotation','approved_by',"BIGINT","BIGINT       DEFAULT NULL");
CALL _i9_add_col('quotation','approved_at',"DATETIME     DEFAULT NULL");
CALL _i9_sync_col('quotation','approved_at',"DATETIME","DATETIME     DEFAULT NULL");
CALL _i9_add_col('quotation','remark',"TEXT           DEFAULT NULL");
CALL _i9_sync_col('quotation','remark',"TEXT","TEXT           DEFAULT NULL");
CALL _i9_add_col('quotation','created_by',"BIGINT         NOT NULL");
CALL _i9_sync_col('quotation','created_by',"BIGINT","BIGINT         NOT NULL");
CALL _i9_add_col('quotation','content_updated_at',"DATETIME DEFAULT NULL COMMENT '内容级修改时间(仅编辑写入)——下游源报价已变更标记(P2)'");
CALL _i9_sync_col('quotation','content_updated_at',"DATETIME","DATETIME DEFAULT NULL COMMENT '内容级修改时间(仅编辑写入)——下游源报价已变更标记(P2)'");
CALL _i9_add_col('quotation','created_at',"DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('quotation','created_at',"DATETIME","DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('quotation','updated_at',"DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('quotation','updated_at',"DATETIME","DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_add_col('quotation','deleted',"TINYINT        NOT NULL DEFAULT 0");
CALL _i9_sync_col('quotation','deleted',"TINYINT","TINYINT        NOT NULL DEFAULT 0");
CALL _i9_add_col('quotation','company_id',"BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");
CALL _i9_sync_col('quotation','company_id',"BIGINT","BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");

-- quotation_item
CALL _i9_add_col('quotation_item','quote_id',"BIGINT         NOT NULL");
CALL _i9_sync_col('quotation_item','quote_id',"BIGINT","BIGINT         NOT NULL");
CALL _i9_add_col('quotation_item','sort_order',"INT            NOT NULL DEFAULT 0");
CALL _i9_sync_col('quotation_item','sort_order',"INT","INT            NOT NULL DEFAULT 0");
CALL _i9_add_col('quotation_item','part',"VARCHAR(200)   DEFAULT NULL COMMENT '部位'");
CALL _i9_sync_col('quotation_item','part',"VARCHAR(200)","VARCHAR(200)   DEFAULT NULL COMMENT '部位'");
CALL _i9_add_col('quotation_item','item_name',"VARCHAR(100)   NOT NULL COMMENT '品名'");
CALL _i9_sync_col('quotation_item','item_name',"VARCHAR(100)","VARCHAR(100)   NOT NULL COMMENT '品名'");
CALL _i9_add_col('quotation_item','width',"VARCHAR(30)    DEFAULT NULL COMMENT '门幅'");
CALL _i9_sync_col('quotation_item','width',"VARCHAR(30)","VARCHAR(30)    DEFAULT NULL COMMENT '门幅'");
CALL _i9_add_col('quotation_item','puller',"VARCHAR(50)    DEFAULT NULL COMMENT '拉头(样衣带入)'");
CALL _i9_sync_col('quotation_item','puller',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '拉头(样衣带入)'");
CALL _i9_add_col('quotation_item','zipper_teeth',"VARCHAR(50)    DEFAULT NULL COMMENT '拉齿(样衣带入)'");
CALL _i9_sync_col('quotation_item','zipper_teeth',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '拉齿(样衣带入)'");
CALL _i9_add_col('quotation_item','code_band',"VARCHAR(50)    DEFAULT NULL COMMENT '码带(样衣带入)'");
CALL _i9_sync_col('quotation_item','code_band',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '码带(样衣带入)'");
CALL _i9_add_col('quotation_item','color',"VARCHAR(200)    DEFAULT NULL COMMENT '颜色'");
CALL _i9_sync_col('quotation_item','color',"VARCHAR(200)","VARCHAR(200)    DEFAULT NULL COMMENT '颜色'");
CALL _i9_add_col('quotation_item','supplier',"VARCHAR(100)   DEFAULT NULL COMMENT '供应商(PDF隐藏)'");
CALL _i9_sync_col('quotation_item','supplier',"VARCHAR(100)","VARCHAR(100)   DEFAULT NULL COMMENT '供应商(PDF隐藏)'");
CALL _i9_add_col('quotation_item','sample_material_id',"BIGINT     DEFAULT NULL COMMENT '来源样衣材料行ID(供应商精确双向同步)'");
CALL _i9_sync_col('quotation_item','sample_material_id',"BIGINT","BIGINT     DEFAULT NULL COMMENT '来源样衣材料行ID(供应商精确双向同步)'");
CALL _i9_add_col('quotation_item','unit',"VARCHAR(20)    DEFAULT NULL COMMENT '计量单位'");
CALL _i9_sync_col('quotation_item','unit',"VARCHAR(20)","VARCHAR(20)    DEFAULT NULL COMMENT '计量单位'");
CALL _i9_add_col('quotation_item','quote_usage',"DECIMAL(15,4)  DEFAULT NULL COMMENT '报价耗用'");
CALL _i9_sync_col('quotation_item','quote_usage',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '报价耗用'");
CALL _i9_add_col('quotation_item','rmb_price',"DECIMAL(15,4)  DEFAULT NULL COMMENT '人民币单价'");
CALL _i9_sync_col('quotation_item','rmb_price',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '人民币单价'");
CALL _i9_add_col('quotation_item','usd_price',"DECIMAL(15,4)  DEFAULT NULL COMMENT '美金单价(自动)'");
CALL _i9_sync_col('quotation_item','usd_price',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '美金单价(自动)'");
CALL _i9_add_col('quotation_item','loss_rate',"DECIMAL(6,2)   NOT NULL DEFAULT 3 COMMENT '损耗%'");
CALL _i9_sync_col('quotation_item','loss_rate',"DECIMAL(6,2)","DECIMAL(6,2)   NOT NULL DEFAULT 3 COMMENT '损耗%'");
CALL _i9_add_col('quotation_item','loss_amount',"DECIMAL(15,4)  DEFAULT NULL COMMENT '含损金额=单价×耗用×(1+损耗)'");
CALL _i9_sync_col('quotation_item','loss_amount',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '含损金额=单价×耗用×(1+损耗)'");
CALL _i9_add_col('quotation_item','remark',"VARCHAR(200)   DEFAULT NULL");
CALL _i9_sync_col('quotation_item','remark',"VARCHAR(200)","VARCHAR(200)   DEFAULT NULL");

-- quotation_fee
CALL _i9_add_col('quotation_fee','quote_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('quotation_fee','quote_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('quotation_fee','sort_order',"INT           NOT NULL DEFAULT 0");
CALL _i9_sync_col('quotation_fee','sort_order',"INT","INT           NOT NULL DEFAULT 0");
CALL _i9_add_col('quotation_fee','fee_name',"VARCHAR(100)  NOT NULL COMMENT '费用名称'");
CALL _i9_sync_col('quotation_fee','fee_name',"VARCHAR(100)","VARCHAR(100)  NOT NULL COMMENT '费用名称'");
CALL _i9_add_col('quotation_fee','rmb_price',"DECIMAL(15,4) DEFAULT NULL COMMENT '人民币单价'");
CALL _i9_sync_col('quotation_fee','rmb_price',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '人民币单价'");
CALL _i9_add_col('quotation_fee','usd_price',"DECIMAL(15,4) DEFAULT NULL COMMENT '美金单价(自动)'");
CALL _i9_sync_col('quotation_fee','usd_price',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '美金单价(自动)'");
CALL _i9_add_col('quotation_fee','quote_usage',"DECIMAL(15,4) NOT NULL DEFAULT 1 COMMENT '报价耗用'");
CALL _i9_sync_col('quotation_fee','quote_usage',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL DEFAULT 1 COMMENT '报价耗用'");

-- order_main
CALL _i9_add_col('order_main','order_no',"VARCHAR(20)   NOT NULL COMMENT 'O-YYYYMMDD-001'");
CALL _i9_sync_col('order_main','order_no',"VARCHAR(20)","VARCHAR(20)   NOT NULL COMMENT 'O-YYYYMMDD-001'");
CALL _i9_add_col('order_main','bds_order_no',"VARCHAR(100)  DEFAULT NULL COMMENT 'BDS订单号'");
CALL _i9_sync_col('order_main','bds_order_no',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT 'BDS订单号'");
CALL _i9_add_col('order_main','customer_po',"VARCHAR(255)  DEFAULT NULL COMMENT '客户PO号(可含多个,逗号分隔——一张订单常跨多个PO)'");
CALL _i9_sync_col('order_main','customer_po',"VARCHAR(255)","VARCHAR(255)  DEFAULT NULL COMMENT '客户PO号(可含多个,逗号分隔——一张订单常跨多个PO)'");
CALL _i9_add_col('order_main','customer_id',"BIGINT        NOT NULL COMMENT '中间商客户ID'");
CALL _i9_sync_col('order_main','customer_id',"BIGINT","BIGINT        NOT NULL COMMENT '中间商客户ID'");
CALL _i9_add_col('order_main','quote_id',"BIGINT        DEFAULT NULL COMMENT '关联报价'");
CALL _i9_sync_col('order_main','quote_id',"BIGINT","BIGINT        DEFAULT NULL COMMENT '关联报价'");
CALL _i9_add_col('order_main','style_name',"VARCHAR(100)  DEFAULT NULL");
CALL _i9_sync_col('order_main','style_name',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL");
CALL _i9_add_col('order_main','style_no',"VARCHAR(100)  DEFAULT NULL COMMENT '客户款号'");
CALL _i9_sync_col('order_main','style_no',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '客户款号'");
CALL _i9_add_col('order_main','middleman_name',"VARCHAR(100)  DEFAULT NULL COMMENT '中间商名称(报价带入)'");
CALL _i9_sync_col('order_main','middleman_name',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '中间商名称(报价带入)'");
CALL _i9_add_col('order_main','buyer_id',"BIGINT        DEFAULT NULL COMMENT '最终买家'");
CALL _i9_sync_col('order_main','buyer_id',"BIGINT","BIGINT        DEFAULT NULL COMMENT '最终买家'");
CALL _i9_add_col('order_main','buyer_name',"VARCHAR(100)  DEFAULT NULL");
CALL _i9_sync_col('order_main','buyer_name',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL");
CALL _i9_add_col('order_main','delivery_date',"DATE          DEFAULT NULL COMMENT '约定交期'");
CALL _i9_sync_col('order_main','delivery_date',"DATE","DATE          DEFAULT NULL COMMENT '约定交期'");
CALL _i9_add_col('order_main','qty_total',"INT           NOT NULL DEFAULT 0 COMMENT '大货总数量'");
CALL _i9_sync_col('order_main','qty_total',"INT","INT           NOT NULL DEFAULT 0 COMMENT '大货总数量'");
CALL _i9_add_col('order_main','currency',"VARCHAR(5)    NOT NULL DEFAULT 'USD'");
CALL _i9_sync_col('order_main','currency',"VARCHAR(5)","VARCHAR(5)    NOT NULL DEFAULT 'USD'");
CALL _i9_add_col('order_main','unit_price',"DECIMAL(15,4) DEFAULT NULL COMMENT '单品单价'");
CALL _i9_sync_col('order_main','unit_price',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '单品单价'");
CALL _i9_add_col('order_main','total_amount',"DECIMAL(15,4) DEFAULT NULL COMMENT '总金额'");
CALL _i9_sync_col('order_main','total_amount',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '总金额'");
CALL _i9_add_col('order_main','commission_rate',"DECIMAL(6,2) NOT NULL DEFAULT 0 COMMENT '佣金%'");
CALL _i9_sync_col('order_main','commission_rate',"DECIMAL(6,2)","DECIMAL(6,2) NOT NULL DEFAULT 0 COMMENT '佣金%'");
CALL _i9_add_col('order_main','external_no',"VARCHAR(50) DEFAULT NULL COMMENT '外部单号(在产订单迁移,P3#43)'");
CALL _i9_sync_col('order_main','external_no',"VARCHAR(50)","VARCHAR(50) DEFAULT NULL COMMENT '外部单号(在产订单迁移,P3#43)'");
CALL _i9_add_col('order_main','factory_id',"BIGINT        DEFAULT NULL COMMENT '生产工厂(绑定订单)'");
CALL _i9_sync_col('order_main','factory_id',"BIGINT","BIGINT        DEFAULT NULL COMMENT '生产工厂(绑定订单)'");
CALL _i9_add_col('order_main','salesperson',"VARCHAR(50)   DEFAULT NULL COMMENT '外销员'");
CALL _i9_sync_col('order_main','salesperson',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '外销员'");
CALL _i9_add_col('order_main','make_date',"DATE          DEFAULT NULL COMMENT '制单日期'");
CALL _i9_sync_col('order_main','make_date',"DATE","DATE          DEFAULT NULL COMMENT '制单日期'");
CALL _i9_add_col('order_main','split_mode',"VARCHAR(10)   NOT NULL DEFAULT 'NONE' COMMENT '整单核算模式 NONE/BY_SIZE/BY_COLOR'");
CALL _i9_sync_col('order_main','split_mode',"VARCHAR(10)","VARCHAR(10)   NOT NULL DEFAULT 'NONE' COMMENT '整单核算模式 NONE/BY_SIZE/BY_COLOR'");
CALL _i9_add_col('order_main','att_artwork',"TEXT          DEFAULT NULL COMMENT '附件·彩稿(多文件URL逗号分隔)'");
CALL _i9_sync_col('order_main','att_artwork',"TEXT","TEXT          DEFAULT NULL COMMENT '附件·彩稿(多文件URL逗号分隔)'");
CALL _i9_add_col('order_main','att_sizechart',"TEXT          DEFAULT NULL COMMENT '附件·大货尺寸表'");
CALL _i9_sync_col('order_main','att_sizechart',"TEXT","TEXT          DEFAULT NULL COMMENT '附件·大货尺寸表'");
CALL _i9_add_col('order_main','att_board',"TEXT          DEFAULT NULL COMMENT '附件·大货纸板'");
CALL _i9_sync_col('order_main','att_board',"TEXT","TEXT          DEFAULT NULL COMMENT '附件·大货纸板'");
CALL _i9_add_col('order_main','att_packing',"TEXT          DEFAULT NULL COMMENT '附件·包装资料'");
CALL _i9_sync_col('order_main','att_packing',"TEXT","TEXT          DEFAULT NULL COMMENT '附件·包装资料'");
CALL _i9_add_col('order_main','att_filling',"TEXT          DEFAULT NULL COMMENT '附件·填充量'");
CALL _i9_sync_col('order_main','att_filling',"TEXT","TEXT          DEFAULT NULL COMMENT '附件·填充量'");
CALL _i9_add_col('order_main','att_po',"TEXT          DEFAULT NULL COMMENT '附件·客人 PO 原件（#76）'");
CALL _i9_sync_col('order_main','att_po',"TEXT","TEXT          DEFAULT NULL COMMENT '附件·客人 PO 原件（#76）'");
CALL _i9_add_col('order_main','settled_at',"DATETIME      DEFAULT NULL COMMENT '已结清时间（#76：出口发票张张收齐且结算单全部确认；不改 status 含义）'");
CALL _i9_sync_col('order_main','settled_at',"DATETIME","DATETIME      DEFAULT NULL COMMENT '已结清时间（#76：出口发票张张收齐且结算单全部确认；不改 status 含义）'");
CALL _i9_add_col('order_main','status',"ENUM('DRAFT','CONFIRMED','CONTRACTED','PRODUCING','DONE') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_sync_col('order_main','status',"ENUM('DRAFT','CONFIRMED','CONTRACTED','PRODUCING','DONE')","ENUM('DRAFT','CONFIRMED','CONTRACTED','PRODUCING','DONE') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_add_col('order_main','approval_status',"ENUM('NONE','PENDING','APPROVED') NOT NULL DEFAULT 'NONE' COMMENT '金额阈值审批'");
CALL _i9_sync_col('order_main','approval_status',"ENUM('NONE','PENDING','APPROVED')","ENUM('NONE','PENDING','APPROVED') NOT NULL DEFAULT 'NONE' COMMENT '金额阈值审批'");
CALL _i9_add_col('order_main','approved_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('order_main','approved_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('order_main','approved_at',"DATETIME      DEFAULT NULL");
CALL _i9_sync_col('order_main','approved_at',"DATETIME","DATETIME      DEFAULT NULL");
CALL _i9_add_col('order_main','remark',"TEXT          DEFAULT NULL");
CALL _i9_sync_col('order_main','remark',"TEXT","TEXT          DEFAULT NULL");
CALL _i9_add_col('order_main','created_by',"BIGINT        NOT NULL");
CALL _i9_sync_col('order_main','created_by',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('order_main','content_updated_at',"DATETIME DEFAULT NULL COMMENT '内容级修改时间——合同侧源订单已变更标记(P2)'");
CALL _i9_sync_col('order_main','content_updated_at',"DATETIME","DATETIME DEFAULT NULL COMMENT '内容级修改时间——合同侧源订单已变更标记(P2)'");
CALL _i9_add_col('order_main','quote_synced_at',"DATETIME DEFAULT NULL COMMENT '最近从报价导入时间——源报价已变更标记(P2)'");
CALL _i9_sync_col('order_main','quote_synced_at',"DATETIME","DATETIME DEFAULT NULL COMMENT '最近从报价导入时间——源报价已变更标记(P2)'");
CALL _i9_add_col('order_main','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('order_main','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('order_main','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('order_main','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_add_col('order_main','deleted',"TINYINT       NOT NULL DEFAULT 0");
CALL _i9_sync_col('order_main','deleted',"TINYINT","TINYINT       NOT NULL DEFAULT 0");
CALL _i9_add_col('order_main','company_id',"BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");
CALL _i9_sync_col('order_main','company_id',"BIGINT","BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");

-- order_size_matrix
CALL _i9_add_col('order_size_matrix','order_id',"BIGINT   NOT NULL");
CALL _i9_sync_col('order_size_matrix','order_id',"BIGINT","BIGINT   NOT NULL");
CALL _i9_add_col('order_size_matrix','matrix_data',"JSON     NOT NULL COMMENT '颜色×尺码矩阵 {colors:[],sizes:[],cells:{}}'");
CALL _i9_sync_col('order_size_matrix','matrix_data',"JSON","JSON     NOT NULL COMMENT '颜色×尺码矩阵 {colors:[],sizes:[],cells:{}}'");
CALL _i9_add_col('order_size_matrix','updated_at',"DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('order_size_matrix','updated_at',"DATETIME","DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- order_material
CALL _i9_add_col('order_material','order_id',"BIGINT         NOT NULL");
CALL _i9_sync_col('order_material','order_id',"BIGINT","BIGINT         NOT NULL");
CALL _i9_add_col('order_material','quote_item_id',"BIGINT         DEFAULT NULL COMMENT '来源报价明细'");
CALL _i9_sync_col('order_material','quote_item_id',"BIGINT","BIGINT         DEFAULT NULL COMMENT '来源报价明细'");
CALL _i9_add_col('order_material','item_name',"VARCHAR(100)   NOT NULL COMMENT '品名(报价带入,可改)'");
CALL _i9_sync_col('order_material','item_name',"VARCHAR(100)","VARCHAR(100)   NOT NULL COMMENT '品名(报价带入,可改)'");
CALL _i9_add_col('order_material','part',"VARCHAR(200)   DEFAULT NULL COMMENT '部位'");
CALL _i9_sync_col('order_material','part',"VARCHAR(200)","VARCHAR(200)   DEFAULT NULL COMMENT '部位'");
CALL _i9_add_col('order_material','width',"VARCHAR(50)    DEFAULT NULL COMMENT '门幅/尺寸'");
CALL _i9_sync_col('order_material','width',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '门幅/尺寸'");
CALL _i9_add_col('order_material','color',"VARCHAR(200)   DEFAULT NULL COMMENT '颜色'");
CALL _i9_sync_col('order_material','color',"VARCHAR(200)","VARCHAR(200)   DEFAULT NULL COMMENT '颜色'");
CALL _i9_add_col('order_material','composition',"VARCHAR(100)   DEFAULT NULL COMMENT '成份'");
CALL _i9_sync_col('order_material','composition',"VARCHAR(100)","VARCHAR(100)   DEFAULT NULL COMMENT '成份'");
CALL _i9_add_col('order_material','puller',"VARCHAR(50)    DEFAULT NULL COMMENT '拉头(报价带入,可改)'");
CALL _i9_sync_col('order_material','puller',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '拉头(报价带入,可改)'");
CALL _i9_add_col('order_material','zipper_teeth',"VARCHAR(50)    DEFAULT NULL COMMENT '拉齿(报价带入,可改)'");
CALL _i9_sync_col('order_material','zipper_teeth',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '拉齿(报价带入,可改)'");
CALL _i9_add_col('order_material','code_band',"VARCHAR(50)    DEFAULT NULL COMMENT '码带(报价带入,可改)'");
CALL _i9_sync_col('order_material','code_band',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '码带(报价带入,可改)'");
CALL _i9_add_col('order_material','supplier',"VARCHAR(100)   DEFAULT NULL COMMENT '供应商'");
CALL _i9_sync_col('order_material','supplier',"VARCHAR(100)","VARCHAR(100)   DEFAULT NULL COMMENT '供应商'");
CALL _i9_add_col('order_material','split_mode',"VARCHAR(10)    NOT NULL DEFAULT 'NONE' COMMENT '拆分 NONE/BY_SIZE/BY_COLOR'");
CALL _i9_sync_col('order_material','split_mode',"VARCHAR(10)","VARCHAR(10)    NOT NULL DEFAULT 'NONE' COMMENT '拆分 NONE/BY_SIZE/BY_COLOR'");
CALL _i9_add_col('order_material','size_specs',"JSON           DEFAULT NULL COMMENT '各码尺寸(仅BY_SIZE) {\"S\":\"50\",\"M\":\"52\"};空=各码同尺寸'");
CALL _i9_sync_col('order_material','size_specs',"JSON","JSON           DEFAULT NULL COMMENT '各码尺寸(仅BY_SIZE) {\"S\":\"50\",\"M\":\"52\"};空=各码同尺寸'");
CALL _i9_add_col('order_material','unit',"VARCHAR(20)    DEFAULT NULL");
CALL _i9_sync_col('order_material','unit',"VARCHAR(20)","VARCHAR(20)    DEFAULT NULL");
CALL _i9_add_col('order_material','net_usage',"DECIMAL(15,4)  DEFAULT NULL COMMENT '单件耗用'");
CALL _i9_sync_col('order_material','net_usage',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '单件耗用'");
CALL _i9_add_col('order_material','loss_rate',"DECIMAL(6,2)   NOT NULL DEFAULT 3.00 COMMENT '损耗%默认3'");
CALL _i9_sync_col('order_material','loss_rate',"DECIMAL(6,2)","DECIMAL(6,2)   NOT NULL DEFAULT 3.00 COMMENT '损耗%默认3'");
CALL _i9_add_col('order_material','loss_usage',"DECIMAL(15,4)  DEFAULT NULL COMMENT '含损单件耗用=单件×(1+损耗)'");
CALL _i9_sync_col('order_material','loss_usage',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '含损单件耗用=单件×(1+损耗)'");
CALL _i9_add_col('order_material','qty',"INT            DEFAULT NULL COMMENT '大货总数'");
CALL _i9_sync_col('order_material','qty',"INT","INT            DEFAULT NULL COMMENT '大货总数'");
CALL _i9_add_col('order_material','total_purchase',"DECIMAL(15,4)  DEFAULT NULL COMMENT '系统采购量=大货总数×单件×(1+损耗);整数类进1'");
CALL _i9_sync_col('order_material','total_purchase',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '系统采购量=大货总数×单件×(1+损耗);整数类进1'");
CALL _i9_add_col('order_material','final_purchase',"DECIMAL(15,4)  DEFAULT NULL COMMENT '最终采购量(微调,超±10%确认)'");
CALL _i9_sync_col('order_material','final_purchase',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '最终采购量(微调,超±10%确认)'");
CALL _i9_add_col('order_material','final_purchase_manual',"TINYINT DEFAULT NULL COMMENT '最终采购量来源 0=自动/1=手填/null=历史未标注'");
CALL _i9_sync_col('order_material','final_purchase_manual',"TINYINT","TINYINT DEFAULT NULL COMMENT '最终采购量来源 0=自动/1=手填/null=历史未标注'");
CALL _i9_add_col('order_material','round_up',"TINYINT        DEFAULT NULL COMMENT '行内取整覆盖 1=强制取整/0=不取整/null=按单位自动'");
CALL _i9_sync_col('order_material','round_up',"TINYINT","TINYINT        DEFAULT NULL COMMENT '行内取整覆盖 1=强制取整/0=不取整/null=按单位自动'");
CALL _i9_add_col('order_material','unit_price',"DECIMAL(15,4)  DEFAULT NULL COMMENT '采购单价'");
CALL _i9_sync_col('order_material','unit_price',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '采购单价'");
CALL _i9_add_col('order_material','budget',"DECIMAL(15,4)  DEFAULT NULL COMMENT '预算=最终采购量×单价'");
CALL _i9_sync_col('order_material','budget',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '预算=最终采购量×单价'");
CALL _i9_add_col('order_material','sort_order',"INT            NOT NULL DEFAULT 0");
CALL _i9_sync_col('order_material','sort_order',"INT","INT            NOT NULL DEFAULT 0");

-- order_shipment
CALL _i9_add_col('order_shipment','order_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('order_shipment','order_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('order_shipment','shipment_date',"DATE          NOT NULL COMMENT '发货日期'");
CALL _i9_sync_col('order_shipment','shipment_date',"DATE","DATE          NOT NULL COMMENT '发货日期'");
CALL _i9_add_col('order_shipment','qty',"INT           NOT NULL COMMENT '发货件数'");
CALL _i9_sync_col('order_shipment','qty',"INT","INT           NOT NULL COMMENT '发货件数'");
CALL _i9_add_col('order_shipment','cartons',"INT           DEFAULT NULL COMMENT '箱数'");
CALL _i9_sync_col('order_shipment','cartons',"INT","INT           DEFAULT NULL COMMENT '箱数'");
CALL _i9_add_col('order_shipment','tracking_no',"VARCHAR(100)  DEFAULT NULL COMMENT '快递/提单号'");
CALL _i9_sync_col('order_shipment','tracking_no',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '快递/提单号'");
CALL _i9_add_col('order_shipment','remark',"TEXT          DEFAULT NULL");
CALL _i9_sync_col('order_shipment','remark',"TEXT","TEXT          DEFAULT NULL");
CALL _i9_add_col('order_shipment','created_by',"BIGINT        NOT NULL");
CALL _i9_sync_col('order_shipment','created_by',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('order_shipment','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('order_shipment','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- contract
CALL _i9_add_col('contract','contract_no',"VARCHAR(40)    NOT NULL COMMENT 'HT-YYYYMMDD-001；补料合同为「补料-母合同号-序号」故留 40'");
CALL _i9_sync_col('contract','contract_no',"VARCHAR(40)","VARCHAR(40)    NOT NULL COMMENT 'HT-YYYYMMDD-001；补料合同为「补料-母合同号-序号」故留 40'");
CALL _i9_add_col('contract','type',"ENUM('MATERIAL','PROCESS','SUPPLEMENT') NOT NULL COMMENT '合同类型'");
CALL _i9_sync_col('contract','type',"ENUM('MATERIAL','PROCESS','SUPPLEMENT')","ENUM('MATERIAL','PROCESS','SUPPLEMENT') NOT NULL COMMENT '合同类型'");
CALL _i9_add_col('contract','parent_id',"BIGINT         DEFAULT NULL COMMENT '补料合同的父合同'");
CALL _i9_sync_col('contract','parent_id',"BIGINT","BIGINT         DEFAULT NULL COMMENT '补料合同的父合同'");
CALL _i9_add_col('contract','factory_id',"BIGINT         NOT NULL");
CALL _i9_sync_col('contract','factory_id',"BIGINT","BIGINT         NOT NULL");
CALL _i9_add_col('contract','order_id',"BIGINT         NULL");
CALL _i9_sync_col('contract','order_id',"BIGINT","BIGINT         NULL");
CALL _i9_add_col('contract','total_amount',"DECIMAL(15,4)  NOT NULL COMMENT '合同总金额'");
CALL _i9_sync_col('contract','total_amount',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL COMMENT '合同总金额'");
CALL _i9_add_col('contract','currency',"VARCHAR(5)     NOT NULL DEFAULT 'CNY'");
CALL _i9_sync_col('contract','currency',"VARCHAR(5)","VARCHAR(5)     NOT NULL DEFAULT 'CNY'");
CALL _i9_add_col('contract','deposit_ratio',"DECIMAL(5,2)   NOT NULL DEFAULT 30.00 COMMENT '定金比例%'");
CALL _i9_sync_col('contract','deposit_ratio',"DECIMAL(5,2)","DECIMAL(5,2)   NOT NULL DEFAULT 30.00 COMMENT '定金比例%'");
CALL _i9_add_col('contract','mid_ratio',"DECIMAL(5,2)   NOT NULL DEFAULT 40.00 COMMENT '中期款比例%'");
CALL _i9_sync_col('contract','mid_ratio',"DECIMAL(5,2)","DECIMAL(5,2)   NOT NULL DEFAULT 40.00 COMMENT '中期款比例%'");
CALL _i9_add_col('contract','final_ratio',"DECIMAL(5,2)   NOT NULL DEFAULT 30.00 COMMENT '尾款比例%'");
CALL _i9_sync_col('contract','final_ratio',"DECIMAL(5,2)","DECIMAL(5,2)   NOT NULL DEFAULT 30.00 COMMENT '尾款比例%'");
CALL _i9_add_col('contract','last_ship_date',"DATE           DEFAULT NULL COMMENT '最后发货日'");
CALL _i9_sync_col('contract','last_ship_date',"DATE","DATE           DEFAULT NULL COMMENT '最后发货日'");
CALL _i9_add_col('contract','ship_done_at',"DATETIME       DEFAULT NULL COMMENT '供应商宣布发货完成时间(门户C3;开票后闭环到已完成)'");
CALL _i9_sync_col('contract','ship_done_at',"DATETIME","DATETIME       DEFAULT NULL COMMENT '供应商宣布发货完成时间(门户C3;开票后闭环到已完成)'");
CALL _i9_add_col('contract','stamp_mode',"VARCHAR(10)    DEFAULT NULL COMMENT '盖章方式 ESEAL/PAPER(A3)'");
CALL _i9_sync_col('contract','stamp_mode',"VARCHAR(10)","VARCHAR(10)    DEFAULT NULL COMMENT '盖章方式 ESEAL/PAPER(A3)'");
CALL _i9_add_col('contract','stamp_paper_url',"VARCHAR(500)   DEFAULT NULL COMMENT '纸质盖章照片(A3)'");
CALL _i9_sync_col('contract','stamp_paper_url',"VARCHAR(500)","VARCHAR(500)   DEFAULT NULL COMMENT '纸质盖章照片(A3)'");
CALL _i9_add_col('contract','ship_to_address',"VARCHAR(200)   DEFAULT NULL COMMENT '收货地址(发货带入)'");
CALL _i9_sync_col('contract','ship_to_address',"VARCHAR(200)","VARCHAR(200)   DEFAULT NULL COMMENT '收货地址(发货带入)'");
CALL _i9_add_col('contract','shipped_qty',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '累计已发数量(批次累计)'");
CALL _i9_sync_col('contract','shipped_qty',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '累计已发数量(批次累计)'");
CALL _i9_add_col('contract','account_period_days',"INT            NOT NULL DEFAULT 90 COMMENT '账期天数(材料90/加工45,发货日+账期=到期日)'");
CALL _i9_sync_col('contract','account_period_days',"INT","INT            NOT NULL DEFAULT 90 COMMENT '账期天数(材料90/加工45,发货日+账期=到期日)'");
CALL _i9_add_col('contract','due_date',"DATE           DEFAULT NULL COMMENT '账期截止日'");
CALL _i9_sync_col('contract','due_date',"DATE","DATE           DEFAULT NULL COMMENT '账期截止日'");
CALL _i9_add_col('contract','sign_place',"VARCHAR(100)   DEFAULT NULL COMMENT '签约地点(默认本司地址)'");
CALL _i9_sync_col('contract','sign_place',"VARCHAR(100)","VARCHAR(100)   DEFAULT NULL COMMENT '签约地点(默认本司地址)'");
CALL _i9_add_col('contract','sign_date',"DATE           DEFAULT NULL COMMENT '签约日期(默认今天)'");
CALL _i9_sync_col('contract','sign_date',"DATE","DATE           DEFAULT NULL COMMENT '签约日期(默认今天)'");
CALL _i9_add_col('contract','company_id',"BIGINT         DEFAULT NULL COMMENT '乙方/委托方=本司主体(company_profile)'");
CALL _i9_sync_col('contract','company_id',"BIGINT","BIGINT         DEFAULT NULL COMMENT '乙方/委托方=本司主体(company_profile)'");
CALL _i9_add_col('contract','company_rep',"VARCHAR(50)    DEFAULT NULL COMMENT '乙方/委托方代表(默认登录业务员)'");
CALL _i9_sync_col('contract','company_rep',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '乙方/委托方代表(默认登录业务员)'");
CALL _i9_add_col('contract','guarantor',"VARCHAR(50)    DEFAULT NULL COMMENT '担保人(丙方,选填)'");
CALL _i9_sync_col('contract','guarantor',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '担保人(丙方,选填)'");
CALL _i9_add_col('contract','guarantor_id_photo',"VARCHAR(500)   DEFAULT NULL COMMENT '担保人身份证照片URL(选填)'");
CALL _i9_sync_col('contract','guarantor_id_photo',"VARCHAR(500)","VARCHAR(500)   DEFAULT NULL COMMENT '担保人身份证照片URL(选填)'");
CALL _i9_add_col('contract','delivery_deadline',"DATE           DEFAULT NULL COMMENT '交货期限(加工=订单交期-10天/材料=-45天)'");
CALL _i9_sync_col('contract','delivery_deadline',"DATE","DATE           DEFAULT NULL COMMENT '交货期限(加工=订单交期-10天/材料=-45天)'");
CALL _i9_add_col('contract','style_nos',"VARCHAR(500)   DEFAULT NULL COMMENT '关联款号(多选逗号分隔)'");
CALL _i9_sync_col('contract','style_nos',"VARCHAR(500)","VARCHAR(500)   DEFAULT NULL COMMENT '关联款号(多选逗号分隔)'");
CALL _i9_add_col('contract','price_includes',"JSON           DEFAULT NULL COMMENT '价格包含项勾选(加工合同,汇入PDF)'");
CALL _i9_sync_col('contract','price_includes',"JSON","JSON           DEFAULT NULL COMMENT '价格包含项勾选(加工合同,汇入PDF)'");
CALL _i9_add_col('contract','vat_rate',"DECIMAL(5,2)   DEFAULT NULL COMMENT '增值税%(加工默认13,含税不另计)'");
CALL _i9_sync_col('contract','vat_rate',"DECIMAL(5,2)","DECIMAL(5,2)   DEFAULT NULL COMMENT '增值税%(加工默认13,含税不另计)'");
CALL _i9_add_col('contract','price_other',"VARCHAR(200)   DEFAULT NULL COMMENT '价格包含项·其他说明'");
CALL _i9_sync_col('contract','price_other',"VARCHAR(200)","VARCHAR(200)   DEFAULT NULL COMMENT '价格包含项·其他说明'");
CALL _i9_add_col('contract','terms_json',"JSON           DEFAULT NULL COMMENT '合同条款模板填空(key→条款文本)'");
CALL _i9_sync_col('contract','terms_json',"JSON","JSON           DEFAULT NULL COMMENT '合同条款模板填空(key→条款文本)'");
CALL _i9_add_col('contract','portal_status',"ENUM('DRAFT','PUSHED','STAMPED','SHIPPING','RECONCILED','COMPLETED') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_sync_col('contract','portal_status',"ENUM('DRAFT','PUSHED','STAMPED','SHIPPING','RECONCILED','COMPLETED')","ENUM('DRAFT','PUSHED','STAMPED','SHIPPING','RECONCILED','COMPLETED') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_add_col('contract','pushed_at',"DATETIME       DEFAULT NULL COMMENT '推送门户时间'");
CALL _i9_sync_col('contract','pushed_at',"DATETIME","DATETIME       DEFAULT NULL COMMENT '推送门户时间'");
CALL _i9_add_col('contract','stamped_at',"DATETIME       DEFAULT NULL COMMENT '供应商盖章时间'");
CALL _i9_sync_col('contract','stamped_at',"DATETIME","DATETIME       DEFAULT NULL COMMENT '供应商盖章时间'");
CALL _i9_add_col('contract','stamped_by_supplier',"VARCHAR(100)   DEFAULT NULL COMMENT '盖章供应商账号'");
CALL _i9_sync_col('contract','stamped_by_supplier',"VARCHAR(100)","VARCHAR(100)   DEFAULT NULL COMMENT '盖章供应商账号'");
CALL _i9_add_col('contract','snapshot_json',"JSON           DEFAULT NULL COMMENT '盖章时快照数据'");
CALL _i9_sync_col('contract','snapshot_json',"JSON","JSON           DEFAULT NULL COMMENT '盖章时快照数据'");
CALL _i9_add_col('contract','revised',"TINYINT        NOT NULL DEFAULT 0 COMMENT '撤销推送后修改重推标记(门户提示合同已更新;盖章后清零)'");
CALL _i9_sync_col('contract','revised',"TINYINT","TINYINT        NOT NULL DEFAULT 0 COMMENT '撤销推送后修改重推标记(门户提示合同已更新;盖章后清零)'");
CALL _i9_add_col('contract','status',"ENUM('ACTIVE','COMPLETED','CANCELLED') NOT NULL DEFAULT 'ACTIVE'");
CALL _i9_sync_col('contract','status',"ENUM('ACTIVE','COMPLETED','CANCELLED')","ENUM('ACTIVE','COMPLETED','CANCELLED') NOT NULL DEFAULT 'ACTIVE'");
CALL _i9_add_col('contract','approval_status',"ENUM('NONE','PENDING','APPROVED') NOT NULL DEFAULT 'NONE' COMMENT '金额阈值审批'");
CALL _i9_sync_col('contract','approval_status',"ENUM('NONE','PENDING','APPROVED')","ENUM('NONE','PENDING','APPROVED') NOT NULL DEFAULT 'NONE' COMMENT '金额阈值审批'");
CALL _i9_add_col('contract','approved_by',"BIGINT       DEFAULT NULL");
CALL _i9_sync_col('contract','approved_by',"BIGINT","BIGINT       DEFAULT NULL");
CALL _i9_add_col('contract','approved_at',"DATETIME     DEFAULT NULL");
CALL _i9_sync_col('contract','approved_at',"DATETIME","DATETIME     DEFAULT NULL");
CALL _i9_add_col('contract','remark',"TEXT           DEFAULT NULL");
CALL _i9_sync_col('contract','remark',"TEXT","TEXT           DEFAULT NULL");
CALL _i9_add_col('contract','created_by',"BIGINT         NOT NULL");
CALL _i9_sync_col('contract','created_by',"BIGINT","BIGINT         NOT NULL");
CALL _i9_add_col('contract','created_at',"DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('contract','created_at',"DATETIME","DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('contract','updated_at',"DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('contract','updated_at',"DATETIME","DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_add_col('contract','deleted',"TINYINT        NOT NULL DEFAULT 0");
CALL _i9_sync_col('contract','deleted',"TINYINT","TINYINT        NOT NULL DEFAULT 0");

-- contract_material
CALL _i9_add_col('contract_material','contract_id',"BIGINT         NOT NULL");
CALL _i9_sync_col('contract_material','contract_id',"BIGINT","BIGINT         NOT NULL");
CALL _i9_add_col('contract_material','sort_order',"INT            NOT NULL DEFAULT 0");
CALL _i9_sync_col('contract_material','sort_order',"INT","INT            NOT NULL DEFAULT 0");
CALL _i9_add_col('contract_material','item_name',"VARCHAR(100)   NOT NULL COMMENT '材料名称'");
CALL _i9_sync_col('contract_material','item_name',"VARCHAR(100)","VARCHAR(100)   NOT NULL COMMENT '材料名称'");
CALL _i9_add_col('contract_material','spec',"VARCHAR(200)   DEFAULT NULL COMMENT '规格型号'");
CALL _i9_sync_col('contract_material','spec',"VARCHAR(200)","VARCHAR(200)   DEFAULT NULL COMMENT '规格型号'");
CALL _i9_add_col('contract_material','puller',"VARCHAR(50)    DEFAULT NULL COMMENT '拉头(订单带入,合同快照)'");
CALL _i9_sync_col('contract_material','puller',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '拉头(订单带入,合同快照)'");
CALL _i9_add_col('contract_material','zipper_teeth',"VARCHAR(50)    DEFAULT NULL COMMENT '拉齿(订单带入,合同快照)'");
CALL _i9_sync_col('contract_material','zipper_teeth',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '拉齿(订单带入,合同快照)'");
CALL _i9_add_col('contract_material','code_band',"VARCHAR(50)    DEFAULT NULL COMMENT '码带(订单带入,合同快照)'");
CALL _i9_sync_col('contract_material','code_band',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '码带(订单带入,合同快照)'");
CALL _i9_add_col('contract_material','unit',"VARCHAR(20)    DEFAULT NULL COMMENT '单位'");
CALL _i9_sync_col('contract_material','unit',"VARCHAR(20)","VARCHAR(20)    DEFAULT NULL COMMENT '单位'");
CALL _i9_add_col('contract_material','unit_price',"DECIMAL(15,4)  NOT NULL COMMENT '单价'");
CALL _i9_sync_col('contract_material','unit_price',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL COMMENT '单价'");
CALL _i9_add_col('contract_material','qty',"DECIMAL(15,4)  NOT NULL COMMENT '数量'");
CALL _i9_sync_col('contract_material','qty',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL COMMENT '数量'");
CALL _i9_add_col('contract_material','amount',"DECIMAL(15,4)  NOT NULL COMMENT '金额=单价×数量'");
CALL _i9_sync_col('contract_material','amount',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL COMMENT '金额=单价×数量'");
CALL _i9_add_col('contract_material','qty_source',"VARCHAR(20)    DEFAULT NULL COMMENT '数量来源:采购量含损耗/大货数'");
CALL _i9_sync_col('contract_material','qty_source',"VARCHAR(20)","VARCHAR(20)    DEFAULT NULL COMMENT '数量来源:采购量含损耗/大货数'");
CALL _i9_add_col('contract_material','color',"VARCHAR(200)    DEFAULT NULL COMMENT '颜色(分色行)'");
CALL _i9_sync_col('contract_material','color',"VARCHAR(200)","VARCHAR(200)    DEFAULT NULL COMMENT '颜色(分色行)'");
CALL _i9_add_col('contract_material','size',"VARCHAR(30)    DEFAULT NULL COMMENT '尺码/码(分码行)'");
CALL _i9_sync_col('contract_material','size',"VARCHAR(30)","VARCHAR(30)    DEFAULT NULL COMMENT '尺码/码(分码行)'");
CALL _i9_add_col('contract_material','style_no',"VARCHAR(50)    DEFAULT NULL COMMENT '款号(多款号同表随行标注)'");
CALL _i9_sync_col('contract_material','style_no',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '款号(多款号同表随行标注)'");
CALL _i9_add_col('contract_material','delivery_date',"DATE          DEFAULT NULL COMMENT '行交货期限(材料默认=款交期-45天)'");
CALL _i9_sync_col('contract_material','delivery_date',"DATE","DATE          DEFAULT NULL COMMENT '行交货期限(材料默认=款交期-45天)'");
CALL _i9_add_col('contract_material','photo_url',"VARCHAR(500)   DEFAULT NULL COMMENT '材料照片URL'");
CALL _i9_sync_col('contract_material','photo_url',"VARCHAR(500)","VARCHAR(500)   DEFAULT NULL COMMENT '材料照片URL'");
CALL _i9_add_col('contract_material','remark',"VARCHAR(200)   DEFAULT NULL");
CALL _i9_sync_col('contract_material','remark',"VARCHAR(200)","VARCHAR(200)   DEFAULT NULL");
CALL _i9_add_col('contract_material','order_material_id',"BIGINT    DEFAULT NULL COMMENT '来源订单材料行ID(订单编辑页标记「已生成合同」用;手工建的合同为NULL)'");
CALL _i9_sync_col('contract_material','order_material_id',"BIGINT","BIGINT    DEFAULT NULL COMMENT '来源订单材料行ID(订单编辑页标记「已生成合同」用;手工建的合同为NULL)'");

-- contract_shipment
CALL _i9_add_col('contract_shipment','contract_id',"BIGINT         NOT NULL");
CALL _i9_sync_col('contract_shipment','contract_id',"BIGINT","BIGINT         NOT NULL");
CALL _i9_add_col('contract_shipment','ship_no',"VARCHAR(30)    DEFAULT NULL COMMENT '发货单号 FH-款号-序号'");
CALL _i9_sync_col('contract_shipment','ship_no',"VARCHAR(30)","VARCHAR(30)    DEFAULT NULL COMMENT '发货单号 FH-款号-序号'");
CALL _i9_add_col('contract_shipment','qty',"DECIMAL(15,4)  NOT NULL COMMENT '本批发货数量'");
CALL _i9_sync_col('contract_shipment','qty',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL COMMENT '本批发货数量'");
CALL _i9_add_col('contract_shipment','snapshot_unit_price',"DECIMAL(15,4) DEFAULT NULL COMMENT '逐批锁定单价(发货当时合同单价快照)'");
CALL _i9_sync_col('contract_shipment','snapshot_unit_price',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '逐批锁定单价(发货当时合同单价快照)'");
CALL _i9_add_col('contract_shipment','amount',"DECIMAL(15,4)  DEFAULT NULL COMMENT '本批金额'");
CALL _i9_sync_col('contract_shipment','amount',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '本批金额'");
CALL _i9_add_col('contract_shipment','ship_date',"DATE           DEFAULT NULL");
CALL _i9_sync_col('contract_shipment','ship_date',"DATE","DATE           DEFAULT NULL");
CALL _i9_add_col('contract_shipment','operator',"VARCHAR(50)    DEFAULT NULL COMMENT '发货供应商账号'");
CALL _i9_sync_col('contract_shipment','operator',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '发货供应商账号'");
CALL _i9_add_col('contract_shipment','approval_status',"ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING' COMMENT '发货业务审批(门户B2)'");
CALL _i9_sync_col('contract_shipment','approval_status',"ENUM('PENDING','APPROVED','REJECTED')","ENUM('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING' COMMENT '发货业务审批(门户B2)'");
CALL _i9_add_col('contract_shipment','approved_by',"BIGINT         DEFAULT NULL");
CALL _i9_sync_col('contract_shipment','approved_by',"BIGINT","BIGINT         DEFAULT NULL");
CALL _i9_add_col('contract_shipment','approved_at',"DATETIME       DEFAULT NULL");
CALL _i9_sync_col('contract_shipment','approved_at',"DATETIME","DATETIME       DEFAULT NULL");
CALL _i9_add_col('contract_shipment','reconcile_id',"BIGINT         DEFAULT NULL COMMENT '被哪张对账单占用(防重复对账,删单释放)'");
CALL _i9_sync_col('contract_shipment','reconcile_id',"BIGINT","BIGINT         DEFAULT NULL COMMENT '被哪张对账单占用(防重复对账,删单释放)'");
CALL _i9_add_col('contract_shipment','express_company',"VARCHAR(50)    DEFAULT NULL COMMENT '快递公司'");
CALL _i9_sync_col('contract_shipment','express_company',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '快递公司'");
CALL _i9_add_col('contract_shipment','express_no',"VARCHAR(50)    DEFAULT NULL COMMENT '快递单号'");
CALL _i9_sync_col('contract_shipment','express_no',"VARCHAR(50)","VARCHAR(50)    DEFAULT NULL COMMENT '快递单号'");
CALL _i9_add_col('contract_shipment','attach_url',"VARCHAR(500)   DEFAULT NULL COMMENT '附件(装箱单/货物照片)'");
CALL _i9_sync_col('contract_shipment','attach_url',"VARCHAR(500)","VARCHAR(500)   DEFAULT NULL COMMENT '附件(装箱单/货物照片)'");
CALL _i9_add_col('contract_shipment','ship_address',"VARCHAR(255)  DEFAULT NULL COMMENT '本批收货地址(门户发货可临时改,P3#31)'");
CALL _i9_sync_col('contract_shipment','ship_address',"VARCHAR(255)","VARCHAR(255)  DEFAULT NULL COMMENT '本批收货地址(门户发货可临时改,P3#31)'");
CALL _i9_add_col('contract_shipment','merge_no',"VARCHAR(30)   DEFAULT NULL COMMENT '合并发货组号(跨合同合并,P3#29)'");
CALL _i9_sync_col('contract_shipment','merge_no',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '合并发货组号(跨合同合并,P3#29)'");
CALL _i9_add_col('contract_shipment','created_at',"DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('contract_shipment','created_at',"DATETIME","DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- contract_shipment_item
CALL _i9_add_col('contract_shipment_item','shipment_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('contract_shipment_item','shipment_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('contract_shipment_item','material_id',"BIGINT        DEFAULT NULL COMMENT '合同材料行'");
CALL _i9_sync_col('contract_shipment_item','material_id',"BIGINT","BIGINT        DEFAULT NULL COMMENT '合同材料行'");
CALL _i9_add_col('contract_shipment_item','item_name',"VARCHAR(100)  DEFAULT NULL COMMENT '品名快照'");
CALL _i9_sync_col('contract_shipment_item','item_name',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '品名快照'");
CALL _i9_add_col('contract_shipment_item','qty',"DECIMAL(15,4) NOT NULL COMMENT '本行实发数'");
CALL _i9_sync_col('contract_shipment_item','qty',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL COMMENT '本行实发数'");
CALL _i9_add_col('contract_shipment_item','unit_price',"DECIMAL(15,4) DEFAULT NULL COMMENT '行单价快照'");
CALL _i9_sync_col('contract_shipment_item','unit_price',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '行单价快照'");
CALL _i9_add_col('contract_shipment_item','amount',"DECIMAL(15,4) DEFAULT NULL COMMENT '行金额=单价×实发数'");
CALL _i9_sync_col('contract_shipment_item','amount',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '行金额=单价×实发数'");
CALL _i9_add_col('contract_shipment_item','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('contract_shipment_item','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- contract_portal_log
CALL _i9_add_col('contract_portal_log','contract_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('contract_portal_log','contract_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('contract_portal_log','action',"VARCHAR(50)   NOT NULL COMMENT 'PUSH/STAMP/SHIP/RECONCILE/INVOICE'");
CALL _i9_sync_col('contract_portal_log','action',"VARCHAR(50)","VARCHAR(50)   NOT NULL COMMENT 'PUSH/STAMP/SHIP/RECONCILE/INVOICE'");
CALL _i9_add_col('contract_portal_log','operator',"VARCHAR(100)  NOT NULL COMMENT '操作人（账号）'");
CALL _i9_sync_col('contract_portal_log','operator',"VARCHAR(100)","VARCHAR(100)  NOT NULL COMMENT '操作人（账号）'");
CALL _i9_add_col('contract_portal_log','operator_type',"ENUM('INTERNAL','SUPPLIER') NOT NULL DEFAULT 'INTERNAL'");
CALL _i9_sync_col('contract_portal_log','operator_type',"ENUM('INTERNAL','SUPPLIER')","ENUM('INTERNAL','SUPPLIER') NOT NULL DEFAULT 'INTERNAL'");
CALL _i9_add_col('contract_portal_log','remark',"TEXT          DEFAULT NULL");
CALL _i9_sync_col('contract_portal_log','remark',"TEXT","TEXT          DEFAULT NULL");
CALL _i9_add_col('contract_portal_log','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('contract_portal_log','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- reconciliation
CALL _i9_add_col('reconciliation','reconcile_no',"VARCHAR(30)    NOT NULL COMMENT 'DZ-YYYYMMDD-001 或 DZ-NC-YYYYMMDD-001'");
CALL _i9_sync_col('reconciliation','reconcile_no',"VARCHAR(30)","VARCHAR(30)    NOT NULL COMMENT 'DZ-YYYYMMDD-001 或 DZ-NC-YYYYMMDD-001'");
CALL _i9_add_col('reconciliation','type',"ENUM('CONTRACT','NO_CONTRACT','LABOR') NOT NULL DEFAULT 'CONTRACT'");
CALL _i9_sync_col('reconciliation','type',"ENUM('CONTRACT','NO_CONTRACT','LABOR')","ENUM('CONTRACT','NO_CONTRACT','LABOR') NOT NULL DEFAULT 'CONTRACT'");
CALL _i9_add_col('reconciliation','sub_type',"VARCHAR(20)    DEFAULT NULL COMMENT '无合同子类型:EXPENSE/CASH_NO_INVOICE/PREPAY'");
CALL _i9_sync_col('reconciliation','sub_type',"VARCHAR(20)","VARCHAR(20)    DEFAULT NULL COMMENT '无合同子类型:EXPENSE/CASH_NO_INVOICE/PREPAY'");
CALL _i9_add_col('reconciliation','contract_id',"BIGINT         DEFAULT NULL COMMENT '有合同时关联'");
CALL _i9_sync_col('reconciliation','contract_id',"BIGINT","BIGINT         DEFAULT NULL COMMENT '有合同时关联'");
CALL _i9_add_col('reconciliation','style_no',"VARCHAR(200)   DEFAULT NULL COMMENT '款号(合同→订单带出,供检索;工时对账为「款A 等N款」)'");
CALL _i9_sync_col('reconciliation','style_no',"VARCHAR(200)","VARCHAR(200)   DEFAULT NULL COMMENT '款号(合同→订单带出,供检索;工时对账为「款A 等N款」)'");
CALL _i9_add_col('reconciliation','factory_id',"BIGINT         DEFAULT NULL COMMENT '供应商对账=加工厂/供应商;工时对账为空'");
CALL _i9_sync_col('reconciliation','factory_id',"BIGINT","BIGINT         DEFAULT NULL COMMENT '供应商对账=加工厂/供应商;工时对账为空'");
CALL _i9_add_col('reconciliation','patternmaker_id',"BIGINT         DEFAULT NULL COMMENT '工时对账受款方版师'");
CALL _i9_sync_col('reconciliation','patternmaker_id',"BIGINT","BIGINT         DEFAULT NULL COMMENT '工时对账受款方版师'");
CALL _i9_add_col('reconciliation','patternmaker_name',"VARCHAR(50)   DEFAULT NULL");
CALL _i9_sync_col('reconciliation','patternmaker_name',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL");
CALL _i9_add_col('reconciliation','currency',"VARCHAR(10)    NOT NULL DEFAULT 'CNY' COMMENT '工时单价币种,默认CNY'");
CALL _i9_sync_col('reconciliation','currency',"VARCHAR(10)","VARCHAR(10)    NOT NULL DEFAULT 'CNY' COMMENT '工时单价币种,默认CNY'");
CALL _i9_add_col('reconciliation','period',"VARCHAR(20)    DEFAULT NULL COMMENT '归属账期(按月合并如2026-07)'");
CALL _i9_sync_col('reconciliation','period',"VARCHAR(20)","VARCHAR(20)    DEFAULT NULL COMMENT '归属账期(按月合并如2026-07)'");
CALL _i9_add_col('reconciliation','total_amount',"DECIMAL(15,4)  NOT NULL COMMENT '对账金额'");
CALL _i9_sync_col('reconciliation','total_amount',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL COMMENT '对账金额'");
CALL _i9_add_col('reconciliation','tax_rate',"DECIMAL(5,2)   DEFAULT NULL COMMENT '税率%'");
CALL _i9_sync_col('reconciliation','tax_rate',"DECIMAL(5,2)","DECIMAL(5,2)   DEFAULT NULL COMMENT '税率%'");
CALL _i9_add_col('reconciliation','tax_amount',"DECIMAL(15,4)  DEFAULT NULL COMMENT '税额'");
CALL _i9_sync_col('reconciliation','tax_amount',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '税额'");
CALL _i9_add_col('reconciliation','invoice_no',"VARCHAR(100)   DEFAULT NULL COMMENT '发票号'");
CALL _i9_sync_col('reconciliation','invoice_no',"VARCHAR(100)","VARCHAR(100)   DEFAULT NULL COMMENT '发票号'");
CALL _i9_add_col('reconciliation','invoice_amount',"DECIMAL(15,4)  DEFAULT NULL COMMENT '发票金额'");
CALL _i9_sync_col('reconciliation','invoice_amount',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '发票金额'");
CALL _i9_add_col('reconciliation','invoice_diff',"DECIMAL(15,4)  DEFAULT NULL COMMENT '发票与对账差额'");
CALL _i9_sync_col('reconciliation','invoice_diff',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '发票与对账差额'");
CALL _i9_add_col('reconciliation','invoice_url',"TEXT           DEFAULT NULL COMMENT '发票原件地址，多份以逗号分隔'");
CALL _i9_sync_col('reconciliation','invoice_url',"TEXT","TEXT           DEFAULT NULL COMMENT '发票原件地址，多份以逗号分隔'");
CALL _i9_add_col('reconciliation','invoice_date',"DATE           DEFAULT NULL COMMENT '原件所列开票日期'");
CALL _i9_sync_col('reconciliation','invoice_date',"DATE","DATE           DEFAULT NULL COMMENT '原件所列开票日期'");
CALL _i9_add_col('reconciliation','invoice_group',"VARCHAR(30)    DEFAULT NULL COMMENT '合并开票组号(供应商一张发票开了多张合同的对账单;同组可共用发票号,2026-10 #135)'");
CALL _i9_sync_col('reconciliation','invoice_group',"VARCHAR(30)","VARCHAR(30)    DEFAULT NULL COMMENT '合并开票组号(供应商一张发票开了多张合同的对账单;同组可共用发票号,2026-10 #135)'");
CALL _i9_add_col('reconciliation','has_invoice',"TINYINT        NOT NULL DEFAULT 0 COMMENT '1=有票 0=无票'");
CALL _i9_sync_col('reconciliation','has_invoice',"TINYINT","TINYINT        NOT NULL DEFAULT 0 COMMENT '1=有票 0=无票'");
CALL _i9_add_col('reconciliation','status',"ENUM('DRAFT','PENDING','REVIEWED','CONFIRMED','PAID') NOT NULL DEFAULT 'DRAFT' COMMENT 'PENDING=待业务复核 REVIEWED=待主管审批(#178 两级)'");
CALL _i9_sync_col('reconciliation','status',"ENUM('DRAFT','PENDING','REVIEWED','CONFIRMED','PAID')","ENUM('DRAFT','PENDING','REVIEWED','CONFIRMED','PAID') NOT NULL DEFAULT 'DRAFT' COMMENT 'PENDING=待业务复核 REVIEWED=待主管审批(#178 两级)'");
CALL _i9_add_col('reconciliation','reviewed_by',"BIGINT         DEFAULT NULL COMMENT '业务复核人(#178)'");
CALL _i9_sync_col('reconciliation','reviewed_by',"BIGINT","BIGINT         DEFAULT NULL COMMENT '业务复核人(#178)'");
CALL _i9_add_col('reconciliation','reviewed_at',"DATETIME       DEFAULT NULL COMMENT '业务复核时间(#178)'");
CALL _i9_sync_col('reconciliation','reviewed_at',"DATETIME","DATETIME       DEFAULT NULL COMMENT '业务复核时间(#178)'");
CALL _i9_add_col('reconciliation','confirmed_by',"BIGINT         DEFAULT NULL COMMENT '主管审批人(#178)'");
CALL _i9_sync_col('reconciliation','confirmed_by',"BIGINT","BIGINT         DEFAULT NULL COMMENT '主管审批人(#178)'");
CALL _i9_add_col('reconciliation','confirmed_at',"DATETIME       DEFAULT NULL");
CALL _i9_sync_col('reconciliation','confirmed_at',"DATETIME","DATETIME       DEFAULT NULL");
CALL _i9_add_col('reconciliation','review_remark',"VARCHAR(500)   DEFAULT NULL COMMENT '主管复核批注/整单退回原因'");
CALL _i9_sync_col('reconciliation','review_remark',"VARCHAR(500)","VARCHAR(500)   DEFAULT NULL COMMENT '主管复核批注/整单退回原因'");
CALL _i9_add_col('reconciliation','business_remark',"VARCHAR(500)   DEFAULT NULL COMMENT '业务复核备注(复核时说明超发/差量等原因,供主管审批查看)'");
CALL _i9_sync_col('reconciliation','business_remark',"VARCHAR(500)","VARCHAR(500)   DEFAULT NULL COMMENT '业务复核备注(复核时说明超发/差量等原因,供主管审批查看)'");
CALL _i9_add_col('reconciliation','over_reason',"VARCHAR(200)  DEFAULT NULL COMMENT '超发放行原因(对账确认时业务填,P2#28)'");
CALL _i9_sync_col('reconciliation','over_reason',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL COMMENT '超发放行原因(对账确认时业务填,P2#28)'");
CALL _i9_add_col('reconciliation','description',"TEXT           DEFAULT NULL COMMENT '无合同费用说明'");
CALL _i9_sync_col('reconciliation','description',"TEXT","TEXT           DEFAULT NULL COMMENT '无合同费用说明'");
CALL _i9_add_col('reconciliation','created_by',"BIGINT         NOT NULL");
CALL _i9_sync_col('reconciliation','created_by',"BIGINT","BIGINT         NOT NULL");
CALL _i9_add_col('reconciliation','created_at',"DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('reconciliation','created_at',"DATETIME","DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('reconciliation','updated_at',"DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('reconciliation','updated_at',"DATETIME","DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_add_col('reconciliation','deleted',"TINYINT        NOT NULL DEFAULT 0");
CALL _i9_sync_col('reconciliation','deleted',"TINYINT","TINYINT        NOT NULL DEFAULT 0");
CALL _i9_add_col('reconciliation','company_id',"BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");
CALL _i9_sync_col('reconciliation','company_id',"BIGINT","BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");
CALL _i9_add_col('reconciliation','invoice_parts',"JSON           NULL COMMENT '同一对账单分开的每张发票及其原件'");
CALL _i9_sync_col('reconciliation','invoice_parts',"JSON","JSON           NULL COMMENT '同一对账单分开的每张发票及其原件'");

-- purchase_invoice_number
CALL _i9_add_col('purchase_invoice_number','invoice_no',"VARCHAR(100) NOT NULL COMMENT '采购发票号，用于登记时逐号加锁'");
CALL _i9_sync_col('purchase_invoice_number','invoice_no',"VARCHAR(100)","VARCHAR(100) NOT NULL COMMENT '采购发票号，用于登记时逐号加锁'");
CALL _i9_add_col('purchase_invoice_number','reconcile_id',"BIGINT       DEFAULT NULL COMMENT '分开多票时该票所属的对账单'");
CALL _i9_sync_col('purchase_invoice_number','reconcile_id',"BIGINT","BIGINT       DEFAULT NULL COMMENT '分开多票时该票所属的对账单'");

-- reconciliation_shipment
CALL _i9_add_col('reconciliation_shipment','reconcile_id',"BIGINT         NOT NULL");
CALL _i9_sync_col('reconciliation_shipment','reconcile_id',"BIGINT","BIGINT         NOT NULL");
CALL _i9_add_col('reconciliation_shipment','shipment_id',"BIGINT         NOT NULL COMMENT '关联出货记录'");
CALL _i9_sync_col('reconciliation_shipment','shipment_id',"BIGINT","BIGINT         NOT NULL COMMENT '关联出货记录'");
CALL _i9_add_col('reconciliation_shipment','contract_id',"BIGINT         DEFAULT NULL COMMENT '一单多合同:本批次来源合同'");
CALL _i9_sync_col('reconciliation_shipment','contract_id',"BIGINT","BIGINT         DEFAULT NULL COMMENT '一单多合同:本批次来源合同'");
CALL _i9_add_col('reconciliation_shipment','style_no',"VARCHAR(60)    DEFAULT NULL COMMENT '一单多合同:本批次款号'");
CALL _i9_sync_col('reconciliation_shipment','style_no',"VARCHAR(60)","VARCHAR(60)    DEFAULT NULL COMMENT '一单多合同:本批次款号'");
CALL _i9_add_col('reconciliation_shipment','item_name',"VARCHAR(100)   NOT NULL COMMENT '材料名（快照）'");
CALL _i9_sync_col('reconciliation_shipment','item_name',"VARCHAR(100)","VARCHAR(100)   NOT NULL COMMENT '材料名（快照）'");
CALL _i9_add_col('reconciliation_shipment','snapshot_unit_price',"DECIMAL(15,4) NOT NULL COMMENT '盖章时快照单价'");
CALL _i9_sync_col('reconciliation_shipment','snapshot_unit_price',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL COMMENT '盖章时快照单价'");
CALL _i9_add_col('reconciliation_shipment','qty',"DECIMAL(15,4)  NOT NULL");
CALL _i9_sync_col('reconciliation_shipment','qty',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL");
CALL _i9_add_col('reconciliation_shipment','amount',"DECIMAL(15,4)  NOT NULL");
CALL _i9_sync_col('reconciliation_shipment','amount',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL");
CALL _i9_add_col('reconciliation_shipment','remark',"VARCHAR(200)   DEFAULT NULL COMMENT '逐批批注'");
CALL _i9_sync_col('reconciliation_shipment','remark',"VARCHAR(200)","VARCHAR(200)   DEFAULT NULL COMMENT '逐批批注'");

-- reconciliation_expense_item
CALL _i9_add_col('reconciliation_expense_item','reconcile_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('reconciliation_expense_item','reconcile_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('reconciliation_expense_item','expense_name',"VARCHAR(200)  NOT NULL COMMENT '费用项目/事由'");
CALL _i9_sync_col('reconciliation_expense_item','expense_name',"VARCHAR(200)","VARCHAR(200)  NOT NULL COMMENT '费用项目/事由'");
CALL _i9_add_col('reconciliation_expense_item','qty',"DECIMAL(15,4) DEFAULT NULL COMMENT '原始费用凭据数量'");
CALL _i9_sync_col('reconciliation_expense_item','qty',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '原始费用凭据数量'");
CALL _i9_add_col('reconciliation_expense_item','unit_price',"DECIMAL(15,4) DEFAULT NULL COMMENT '原始费用凭据单价'");
CALL _i9_sync_col('reconciliation_expense_item','unit_price',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '原始费用凭据单价'");
CALL _i9_add_col('reconciliation_expense_item','amount',"DECIMAL(15,4) NOT NULL");
CALL _i9_sync_col('reconciliation_expense_item','amount',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL");
CALL _i9_add_col('reconciliation_expense_item','style_no',"VARCHAR(60)   DEFAULT NULL COMMENT '相关款号(可空)'");
CALL _i9_sync_col('reconciliation_expense_item','style_no',"VARCHAR(60)","VARCHAR(60)   DEFAULT NULL COMMENT '相关款号(可空)'");
CALL _i9_add_col('reconciliation_expense_item','attach_url',"VARCHAR(500)  DEFAULT NULL COMMENT '附件(收据/无票说明)'");
CALL _i9_sync_col('reconciliation_expense_item','attach_url',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL COMMENT '附件(收据/无票说明)'");

-- reconciliation_labor_item
CALL _i9_add_col('reconciliation_labor_item','reconcile_id',"BIGINT         NOT NULL");
CALL _i9_sync_col('reconciliation_labor_item','reconcile_id',"BIGINT","BIGINT         NOT NULL");
CALL _i9_add_col('reconciliation_labor_item','sample_id',"BIGINT         NOT NULL COMMENT '关联样衣'");
CALL _i9_sync_col('reconciliation_labor_item','sample_id',"BIGINT","BIGINT         NOT NULL COMMENT '关联样衣'");
CALL _i9_add_col('reconciliation_labor_item','sample_no',"VARCHAR(30)    DEFAULT NULL");
CALL _i9_sync_col('reconciliation_labor_item','sample_no',"VARCHAR(30)","VARCHAR(30)    DEFAULT NULL");
CALL _i9_add_col('reconciliation_labor_item','style_no',"VARCHAR(100)   DEFAULT NULL COMMENT '客户款号'");
CALL _i9_sync_col('reconciliation_labor_item','style_no',"VARCHAR(100)","VARCHAR(100)   DEFAULT NULL COMMENT '客户款号'");
CALL _i9_add_col('reconciliation_labor_item','piece_count',"INT            DEFAULT NULL COMMENT '件数(快照)'");
CALL _i9_sync_col('reconciliation_labor_item','piece_count',"INT","INT            DEFAULT NULL COMMENT '件数(快照)'");
CALL _i9_add_col('reconciliation_labor_item','labor_unit_price',"DECIMAL(12,2)  DEFAULT NULL COMMENT '工时单价(快照)'");
CALL _i9_sync_col('reconciliation_labor_item','labor_unit_price',"DECIMAL(12,2)","DECIMAL(12,2)  DEFAULT NULL COMMENT '工时单价(快照)'");
CALL _i9_add_col('reconciliation_labor_item','labor_amount',"DECIMAL(14,2)  DEFAULT NULL COMMENT '工时金额(快照)'");
CALL _i9_sync_col('reconciliation_labor_item','labor_amount',"DECIMAL(14,2)","DECIMAL(14,2)  DEFAULT NULL COMMENT '工时金额(快照)'");

-- prepayment
CALL _i9_add_col('prepayment','factory_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('prepayment','factory_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('prepayment','contract_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('prepayment','contract_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('prepayment','amount',"DECIMAL(15,4) NOT NULL COMMENT '预付款金额'");
CALL _i9_sync_col('prepayment','amount',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL COMMENT '预付款金额'");
CALL _i9_add_col('prepayment','used_amount',"DECIMAL(15,4) NOT NULL DEFAULT 0 COMMENT '已冲抵金额'");
CALL _i9_sync_col('prepayment','used_amount',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL DEFAULT 0 COMMENT '已冲抵金额'");
CALL _i9_add_col('prepayment','balance',"DECIMAL(15,4) NOT NULL COMMENT '余额（冗余字段）'");
CALL _i9_sync_col('prepayment','balance',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL COMMENT '余额（冗余字段）'");
CALL _i9_add_col('prepayment','pay_date',"DATE          NOT NULL");
CALL _i9_sync_col('prepayment','pay_date',"DATE","DATE          NOT NULL");
CALL _i9_add_col('prepayment','remark',"TEXT          DEFAULT NULL");
CALL _i9_sync_col('prepayment','remark',"TEXT","TEXT          DEFAULT NULL");
CALL _i9_add_col('prepayment','allocated_by',"BIGINT        DEFAULT NULL COMMENT '合同分摊经办人'");
CALL _i9_sync_col('prepayment','allocated_by',"BIGINT","BIGINT        DEFAULT NULL COMMENT '合同分摊经办人'");
CALL _i9_add_col('prepayment','allocated_at',"DATETIME      DEFAULT NULL COMMENT '合同分摊登记时间'");
CALL _i9_sync_col('prepayment','allocated_at',"DATETIME","DATETIME      DEFAULT NULL COMMENT '合同分摊登记时间'");
CALL _i9_add_col('prepayment','allocation_note',"VARCHAR(255) DEFAULT NULL COMMENT '历史合同分摊核实依据'");
CALL _i9_sync_col('prepayment','allocation_note',"VARCHAR(255)","VARCHAR(255) DEFAULT NULL COMMENT '历史合同分摊核实依据'");
CALL _i9_add_col('prepayment','created_by',"BIGINT        NOT NULL");
CALL _i9_sync_col('prepayment','created_by',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('prepayment','style_no',"VARCHAR(60) DEFAULT NULL COMMENT '相关款号(预付登记归集,P3#40)'");
CALL _i9_sync_col('prepayment','style_no',"VARCHAR(60)","VARCHAR(60) DEFAULT NULL COMMENT '相关款号(预付登记归集,P3#40)'");
CALL _i9_add_col('prepayment','slip_url',"VARCHAR(500) DEFAULT NULL COMMENT '银行水单(2026-09-11 #134 预付也是真实付款,要留凭证)'");
CALL _i9_sync_col('prepayment','slip_url',"VARCHAR(500)","VARCHAR(500) DEFAULT NULL COMMENT '银行水单(2026-09-11 #134 预付也是真实付款,要留凭证)'");
CALL _i9_add_col('prepayment','bank_serial_no',"VARCHAR(100) DEFAULT NULL COMMENT '银行水单流水号(OCR预填,人工可改)'");
CALL _i9_sync_col('prepayment','bank_serial_no',"VARCHAR(100)","VARCHAR(100) DEFAULT NULL COMMENT '银行水单流水号(OCR预填,人工可改)'");
CALL _i9_add_col('prepayment','statement_url',"VARCHAR(1000) DEFAULT NULL COMMENT '对账单附件(2026-09-20 #145 供应商对账单,图片/PDF/Excel,逗号分隔多份)'");
CALL _i9_sync_col('prepayment','statement_url',"VARCHAR(1000)","VARCHAR(1000) DEFAULT NULL COMMENT '对账单附件(2026-09-20 #145 供应商对账单,图片/PDF/Excel,逗号分隔多份)'");
CALL _i9_add_col('prepayment','invoice_no',"VARCHAR(100)  DEFAULT NULL COMMENT '发票号(2026-10-19 #170 预付款的发票,只存凭证不查重)'");
CALL _i9_sync_col('prepayment','invoice_no',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '发票号(2026-10-19 #170 预付款的发票,只存凭证不查重)'");
CALL _i9_add_col('prepayment','invoice_url',"VARCHAR(1000) DEFAULT NULL COMMENT '发票附件(2026-10-19 #170 图片/PDF,逗号分隔多份)'");
CALL _i9_sync_col('prepayment','invoice_url',"VARCHAR(1000)","VARCHAR(1000) DEFAULT NULL COMMENT '发票附件(2026-10-19 #170 图片/PDF,逗号分隔多份)'");
CALL _i9_add_col('prepayment','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('prepayment','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('prepayment','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('prepayment','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_add_col('prepayment','company_id',"BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");
CALL _i9_sync_col('prepayment','company_id',"BIGINT","BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");

-- prepayment_slip_revision
CALL _i9_add_col('prepayment_slip_revision','prepayment_id',"BIGINT NOT NULL");
CALL _i9_sync_col('prepayment_slip_revision','prepayment_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('prepayment_slip_revision','slip_key',"VARCHAR(50) NOT NULL");
CALL _i9_sync_col('prepayment_slip_revision','slip_key',"VARCHAR(50)","VARCHAR(50) NOT NULL");
CALL _i9_add_col('prepayment_slip_revision','revision',"INT NOT NULL");
CALL _i9_sync_col('prepayment_slip_revision','revision',"INT","INT NOT NULL");
CALL _i9_add_col('prepayment_slip_revision','slip_url',"VARCHAR(500) NOT NULL");
CALL _i9_sync_col('prepayment_slip_revision','slip_url',"VARCHAR(500)","VARCHAR(500) NOT NULL");
CALL _i9_add_col('prepayment_slip_revision','receipt_total',"DECIMAL(15,4) DEFAULT NULL");
CALL _i9_sync_col('prepayment_slip_revision','receipt_total',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL");
CALL _i9_add_col('prepayment_slip_revision','allocated_amount',"DECIMAL(15,4) DEFAULT NULL");
CALL _i9_sync_col('prepayment_slip_revision','allocated_amount',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL");
CALL _i9_add_col('prepayment_slip_revision','remark',"VARCHAR(255) DEFAULT NULL");
CALL _i9_sync_col('prepayment_slip_revision','remark',"VARCHAR(255)","VARCHAR(255) DEFAULT NULL");
CALL _i9_add_col('prepayment_slip_revision','changed_by',"BIGINT DEFAULT NULL");
CALL _i9_sync_col('prepayment_slip_revision','changed_by',"BIGINT","BIGINT DEFAULT NULL");
CALL _i9_add_col('prepayment_slip_revision','created_at',"DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('prepayment_slip_revision','created_at',"DATETIME","DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- prepayment_contract
CALL _i9_add_col('prepayment_contract','prepayment_id',"BIGINT   NOT NULL");
CALL _i9_sync_col('prepayment_contract','prepayment_id',"BIGINT","BIGINT   NOT NULL");
CALL _i9_add_col('prepayment_contract','contract_id',"BIGINT   NOT NULL");
CALL _i9_sync_col('prepayment_contract','contract_id',"BIGINT","BIGINT   NOT NULL");
CALL _i9_add_col('prepayment_contract','allocated_amount',"DECIMAL(15,4) DEFAULT NULL COMMENT '本笔预付归属合同的金额'");
CALL _i9_sync_col('prepayment_contract','allocated_amount',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '本笔预付归属合同的金额'");
CALL _i9_add_col('prepayment_contract','created_at',"DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('prepayment_contract','created_at',"DATETIME","DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- payment_request
CALL _i9_add_col('payment_request','pr_no',"VARCHAR(30)    NOT NULL COMMENT 'PR-YYYYMMDD-001 或 PR-NC-YYYYMMDD-001'");
CALL _i9_sync_col('payment_request','pr_no',"VARCHAR(30)","VARCHAR(30)    NOT NULL COMMENT 'PR-YYYYMMDD-001 或 PR-NC-YYYYMMDD-001'");
CALL _i9_add_col('payment_request','type',"ENUM('CONTRACT','NO_CONTRACT') NOT NULL DEFAULT 'CONTRACT'");
CALL _i9_sync_col('payment_request','type',"ENUM('CONTRACT','NO_CONTRACT')","ENUM('CONTRACT','NO_CONTRACT') NOT NULL DEFAULT 'CONTRACT'");
CALL _i9_add_col('payment_request','reconcile_id',"BIGINT         DEFAULT NULL COMMENT '有合同时关联对账单'");
CALL _i9_sync_col('payment_request','reconcile_id',"BIGINT","BIGINT         DEFAULT NULL COMMENT '有合同时关联对账单'");
CALL _i9_add_col('payment_request','contract_id',"BIGINT         DEFAULT NULL COMMENT '直接选择的付款合同'");
CALL _i9_sync_col('payment_request','contract_id',"BIGINT","BIGINT         DEFAULT NULL COMMENT '直接选择的付款合同'");
CALL _i9_add_col('payment_request','factory_id',"BIGINT         NOT NULL");
CALL _i9_sync_col('payment_request','factory_id',"BIGINT","BIGINT         NOT NULL");
CALL _i9_add_col('payment_request','amount',"DECIMAL(15,4)  NOT NULL COMMENT '申请付款金额'");
CALL _i9_sync_col('payment_request','amount',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL COMMENT '申请付款金额'");
CALL _i9_add_col('payment_request','prepay_offset',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '预付款冲抵金额'");
CALL _i9_sync_col('payment_request','prepay_offset',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '预付款冲抵金额'");
CALL _i9_add_col('payment_request','actual_pay',"DECIMAL(15,4)  DEFAULT NULL COMMENT '实付金额=amount-prepay_offset'");
CALL _i9_sync_col('payment_request','actual_pay',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '实付金额=amount-prepay_offset'");
CALL _i9_add_col('payment_request','account_period_days',"INT          DEFAULT NULL COMMENT '结算账期(合同带入,可人工改)'");
CALL _i9_sync_col('payment_request','account_period_days',"INT","INT          DEFAULT NULL COMMENT '结算账期(合同带入,可人工改)'");
CALL _i9_add_col('payment_request','due_date',"DATE           DEFAULT NULL COMMENT '到期日=出货日+账期(逾期高亮)'");
CALL _i9_sync_col('payment_request','due_date',"DATE","DATE           DEFAULT NULL COMMENT '到期日=出货日+账期(逾期高亮)'");
CALL _i9_add_col('payment_request','paid_total',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '已付总额(分批付款累计)'");
CALL _i9_sync_col('payment_request','paid_total',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '已付总额(分批付款累计)'");
CALL _i9_add_col('payment_request','slip_url',"VARCHAR(500)   DEFAULT NULL COMMENT '水单文件路径'");
CALL _i9_sync_col('payment_request','slip_url',"VARCHAR(500)","VARCHAR(500)   DEFAULT NULL COMMENT '水单文件路径'");
CALL _i9_add_col('payment_request','bank_serial_no',"VARCHAR(100)   DEFAULT NULL COMMENT '银行水单流水号(OCR预填,人工可改)'");
CALL _i9_sync_col('payment_request','bank_serial_no',"VARCHAR(100)","VARCHAR(100)   DEFAULT NULL COMMENT '银行水单流水号(OCR预填,人工可改)'");
CALL _i9_add_col('payment_request','invoice_no',"VARCHAR(100)  DEFAULT NULL COMMENT '发票号(非合同付款自行登记,#92)'");
CALL _i9_sync_col('payment_request','invoice_no',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '发票号(非合同付款自行登记,#92)'");
CALL _i9_add_col('payment_request','invoice_url',"VARCHAR(500)  DEFAULT NULL COMMENT '发票附件(非合同付款自行上传;合同付款的发票在对账单上,#92)'");
CALL _i9_sync_col('payment_request','invoice_url',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL COMMENT '发票附件(非合同付款自行上传;合同付款的发票在对账单上,#92)'");
CALL _i9_add_col('payment_request','bank_name',"VARCHAR(100)  DEFAULT NULL COMMENT '收款银行(无合同付款,P3#40)'");
CALL _i9_sync_col('payment_request','bank_name',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '收款银行(无合同付款,P3#40)'");
CALL _i9_add_col('payment_request','bank_account',"VARCHAR(50)   DEFAULT NULL COMMENT '收款账号'");
CALL _i9_sync_col('payment_request','bank_account',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '收款账号'");
CALL _i9_add_col('payment_request','related_style_no',"VARCHAR(200) DEFAULT NULL COMMENT '相关款号(结算按款号归集;宽度须>=reconciliation.style_no的200,否则带入时截断)'");
CALL _i9_sync_col('payment_request','related_style_no',"VARCHAR(200)","VARCHAR(200) DEFAULT NULL COMMENT '相关款号(结算按款号归集;宽度须>=reconciliation.style_no的200,否则带入时截断)'");
CALL _i9_add_col('payment_request','paid_by',"BIGINT         DEFAULT NULL COMMENT '标记付款操作人'");
CALL _i9_sync_col('payment_request','paid_by',"BIGINT","BIGINT         DEFAULT NULL COMMENT '标记付款操作人'");
CALL _i9_add_col('payment_request','slip_uploaded_at',"DATETIME       DEFAULT NULL");
CALL _i9_sync_col('payment_request','slip_uploaded_at',"DATETIME","DATETIME       DEFAULT NULL");
CALL _i9_add_col('payment_request','approval_status',"ENUM('DRAFT','PENDING','APPROVED','REJECTED','PAID','VOIDED') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_sync_col('payment_request','approval_status',"ENUM('DRAFT','PENDING','APPROVED','REJECTED','PAID','VOIDED')","ENUM('DRAFT','PENDING','APPROVED','REJECTED','PAID','VOIDED') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_add_col('payment_request','voided_by',"BIGINT DEFAULT NULL");
CALL _i9_sync_col('payment_request','voided_by',"BIGINT","BIGINT DEFAULT NULL");
CALL _i9_add_col('payment_request','voided_at',"DATETIME DEFAULT NULL");
CALL _i9_sync_col('payment_request','voided_at',"DATETIME","DATETIME DEFAULT NULL");
CALL _i9_add_col('payment_request','void_reason',"VARCHAR(300) DEFAULT NULL");
CALL _i9_sync_col('payment_request','void_reason',"VARCHAR(300)","VARCHAR(300) DEFAULT NULL");
CALL _i9_add_col('payment_request','submitted_by',"BIGINT         DEFAULT NULL");
CALL _i9_sync_col('payment_request','submitted_by',"BIGINT","BIGINT         DEFAULT NULL");
CALL _i9_add_col('payment_request','submitted_at',"DATETIME       DEFAULT NULL");
CALL _i9_sync_col('payment_request','submitted_at',"DATETIME","DATETIME       DEFAULT NULL");
CALL _i9_add_col('payment_request','approved_by',"BIGINT         DEFAULT NULL");
CALL _i9_sync_col('payment_request','approved_by',"BIGINT","BIGINT         DEFAULT NULL");
CALL _i9_add_col('payment_request','approved_at',"DATETIME       DEFAULT NULL");
CALL _i9_sync_col('payment_request','approved_at',"DATETIME","DATETIME       DEFAULT NULL");
CALL _i9_add_col('payment_request','reject_reason',"TEXT           DEFAULT NULL");
CALL _i9_sync_col('payment_request','reject_reason',"TEXT","TEXT           DEFAULT NULL");
CALL _i9_add_col('payment_request','description',"TEXT           DEFAULT NULL COMMENT '无合同费用说明'");
CALL _i9_sync_col('payment_request','description',"TEXT","TEXT           DEFAULT NULL COMMENT '无合同费用说明'");
CALL _i9_add_col('payment_request','pending_line_count',"INT          NOT NULL DEFAULT 0 COMMENT '待审批明细行数(首次提交=全部行;批准后追加的行另计;>0 进待审批台,2026-10 #157)'");
CALL _i9_sync_col('payment_request','pending_line_count',"INT","INT          NOT NULL DEFAULT 0 COMMENT '待审批明细行数(首次提交=全部行;批准后追加的行另计;>0 进待审批台,2026-10 #157)'");
CALL _i9_add_col('payment_request','closed_at',"DATETIME       DEFAULT NULL COMMENT '结束本单时间(结束后不能再追加明细行,#157)'");
CALL _i9_sync_col('payment_request','closed_at',"DATETIME","DATETIME       DEFAULT NULL COMMENT '结束本单时间(结束后不能再追加明细行,#157)'");
CALL _i9_add_col('payment_request','closed_by',"BIGINT         DEFAULT NULL COMMENT '结束本单操作人'");
CALL _i9_sync_col('payment_request','closed_by',"BIGINT","BIGINT         DEFAULT NULL COMMENT '结束本单操作人'");
CALL _i9_add_col('payment_request','created_by',"BIGINT         NOT NULL");
CALL _i9_sync_col('payment_request','created_by',"BIGINT","BIGINT         NOT NULL");
CALL _i9_add_col('payment_request','created_at',"DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('payment_request','created_at',"DATETIME","DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('payment_request','updated_at',"DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('payment_request','updated_at',"DATETIME","DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_add_col('payment_request','deleted',"TINYINT        NOT NULL DEFAULT 0");
CALL _i9_sync_col('payment_request','deleted',"TINYINT","TINYINT        NOT NULL DEFAULT 0");
CALL _i9_add_col('payment_request','company_id',"BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");
CALL _i9_sync_col('payment_request','company_id',"BIGINT","BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");

-- payment_offset
CALL _i9_add_col('payment_offset','pr_id',"BIGINT NOT NULL");
CALL _i9_sync_col('payment_offset','pr_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('payment_offset','prepayment_id',"BIGINT NOT NULL");
CALL _i9_sync_col('payment_offset','prepayment_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('payment_offset','contract_id',"BIGINT DEFAULT NULL");
CALL _i9_sync_col('payment_offset','contract_id',"BIGINT","BIGINT DEFAULT NULL");
CALL _i9_add_col('payment_offset','mode',"VARCHAR(12) NOT NULL DEFAULT 'MANUAL'");
CALL _i9_sync_col('payment_offset','mode',"VARCHAR(12)","VARCHAR(12) NOT NULL DEFAULT 'MANUAL'");
CALL _i9_add_col('payment_offset','company_id',"BIGINT NOT NULL");
CALL _i9_sync_col('payment_offset','company_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('payment_offset','factory_id',"BIGINT NOT NULL");
CALL _i9_sync_col('payment_offset','factory_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('payment_offset','amount',"DECIMAL(15,4) NOT NULL");
CALL _i9_sync_col('payment_offset','amount',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL");
CALL _i9_add_col('payment_offset','created_by',"BIGINT NOT NULL");
CALL _i9_sync_col('payment_offset','created_by',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('payment_offset','created_at',"DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('payment_offset','created_at',"DATETIME","DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('payment_offset','reversed_by',"BIGINT DEFAULT NULL");
CALL _i9_sync_col('payment_offset','reversed_by',"BIGINT","BIGINT DEFAULT NULL");
CALL _i9_add_col('payment_offset','reversed_at',"DATETIME DEFAULT NULL");
CALL _i9_sync_col('payment_offset','reversed_at',"DATETIME","DATETIME DEFAULT NULL");
CALL _i9_add_col('payment_offset','reason',"VARCHAR(300) DEFAULT NULL");
CALL _i9_sync_col('payment_offset','reason',"VARCHAR(300)","VARCHAR(300) DEFAULT NULL");

-- payment_record
CALL _i9_add_col('payment_record','pr_id',"BIGINT        NOT NULL COMMENT '所属付款申请'");
CALL _i9_sync_col('payment_record','pr_id',"BIGINT","BIGINT        NOT NULL COMMENT '所属付款申请'");
CALL _i9_add_col('payment_record','pay_method',"ENUM('BANK','ACCEPTANCE','OTHER') NOT NULL DEFAULT 'BANK' COMMENT '付款方式:银行转账/承兑汇票/其他'");
CALL _i9_sync_col('payment_record','pay_method',"ENUM('BANK','ACCEPTANCE','OTHER')","ENUM('BANK','ACCEPTANCE','OTHER') NOT NULL DEFAULT 'BANK' COMMENT '付款方式:银行转账/承兑汇票/其他'");
CALL _i9_add_col('payment_record','pay_date',"DATE          NOT NULL");
CALL _i9_sync_col('payment_record','pay_date',"DATE","DATE          NOT NULL");
CALL _i9_add_col('payment_record','amount',"DECIMAL(15,4) NOT NULL COMMENT '本次付款金额'");
CALL _i9_sync_col('payment_record','amount',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL COMMENT '本次付款金额'");
CALL _i9_add_col('payment_record','slip_url',"VARCHAR(500)  DEFAULT NULL COMMENT '付款凭证(水单)'");
CALL _i9_sync_col('payment_record','slip_url',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL COMMENT '付款凭证(水单)'");
CALL _i9_add_col('payment_record','bank_serial_no',"VARCHAR(100) DEFAULT NULL COMMENT '银行水单流水号(OCR预填)'");
CALL _i9_sync_col('payment_record','bank_serial_no',"VARCHAR(100)","VARCHAR(100) DEFAULT NULL COMMENT '银行水单流水号(OCR预填)'");
CALL _i9_add_col('payment_record','remark',"VARCHAR(200)  DEFAULT NULL");
CALL _i9_sync_col('payment_record','remark',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL");
CALL _i9_add_col('payment_record','created_by',"BIGINT        NOT NULL");
CALL _i9_sync_col('payment_record','created_by',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('payment_record','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('payment_record','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- payment_request_line
CALL _i9_add_col('payment_request_line','pr_id',"BIGINT        NOT NULL COMMENT '所属付款申请'");
CALL _i9_sync_col('payment_request_line','pr_id',"BIGINT","BIGINT        NOT NULL COMMENT '所属付款申请'");
CALL _i9_add_col('payment_request_line','line_no',"INT           NOT NULL DEFAULT 1 COMMENT '行号(显示顺序)'");
CALL _i9_sync_col('payment_request_line','line_no',"INT","INT           NOT NULL DEFAULT 1 COMMENT '行号(显示顺序)'");
CALL _i9_add_col('payment_request_line','line_type',"VARCHAR(20)   NOT NULL DEFAULT 'EXPENSE' COMMENT 'EXPENSE 费用行 / RECONCILE 对账单行 / CONTRACT 合同货款(未挂对账单)'");
CALL _i9_sync_col('payment_request_line','line_type',"VARCHAR(20)","VARCHAR(20)   NOT NULL DEFAULT 'EXPENSE' COMMENT 'EXPENSE 费用行 / RECONCILE 对账单行 / CONTRACT 合同货款(未挂对账单)'");
CALL _i9_add_col('payment_request_line','reconcile_id',"BIGINT        DEFAULT NULL COMMENT '对账单行关联的对账单'");
CALL _i9_sync_col('payment_request_line','reconcile_id',"BIGINT","BIGINT        DEFAULT NULL COMMENT '对账单行关联的对账单'");
CALL _i9_add_col('payment_request_line','expense_name',"VARCHAR(200)  DEFAULT NULL COMMENT '费用名称(如 国际快递费)'");
CALL _i9_sync_col('payment_request_line','expense_name',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL COMMENT '费用名称(如 国际快递费)'");
CALL _i9_add_col('payment_request_line','period',"VARCHAR(20)   DEFAULT NULL COMMENT '费用所属月份(如 2026-07)'");
CALL _i9_sync_col('payment_request_line','period',"VARCHAR(20)","VARCHAR(20)   DEFAULT NULL COMMENT '费用所属月份(如 2026-07)'");
CALL _i9_add_col('payment_request_line','style_no',"VARCHAR(200)  DEFAULT NULL COMMENT '相关款号'");
CALL _i9_sync_col('payment_request_line','style_no',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL COMMENT '相关款号'");
CALL _i9_add_col('payment_request_line','amount',"DECIMAL(15,4) NOT NULL COMMENT '本行金额'");
CALL _i9_sync_col('payment_request_line','amount',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL COMMENT '本行金额'");
CALL _i9_add_col('payment_request_line','invoice_no',"VARCHAR(100)  DEFAULT NULL COMMENT '本行发票号(一行一票;同一张票可挂本单多行,不能挂到别的申请)'");
CALL _i9_sync_col('payment_request_line','invoice_no',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '本行发票号(一行一票;同一张票可挂本单多行,不能挂到别的申请)'");
CALL _i9_add_col('payment_request_line','invoice_url',"VARCHAR(500)  DEFAULT NULL COMMENT '本行发票附件,多份逗号分隔'");
CALL _i9_sync_col('payment_request_line','invoice_url',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL COMMENT '本行发票附件,多份逗号分隔'");
CALL _i9_add_col('payment_request_line','remark',"VARCHAR(255)  DEFAULT NULL");
CALL _i9_sync_col('payment_request_line','remark',"VARCHAR(255)","VARCHAR(255)  DEFAULT NULL");
CALL _i9_add_col('payment_request_line','line_status',"ENUM('DRAFT','PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'DRAFT' COMMENT '行审批状态'");
CALL _i9_sync_col('payment_request_line','line_status',"ENUM('DRAFT','PENDING','APPROVED','REJECTED')","ENUM('DRAFT','PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'DRAFT' COMMENT '行审批状态'");
CALL _i9_add_col('payment_request_line','reject_reason',"VARCHAR(500)  DEFAULT NULL");
CALL _i9_sync_col('payment_request_line','reject_reason',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL");
CALL _i9_add_col('payment_request_line','added_after_approval',"TINYINT       NOT NULL DEFAULT 0 COMMENT '1=批准后追加的行(单独审批)'");
CALL _i9_sync_col('payment_request_line','added_after_approval',"TINYINT","TINYINT       NOT NULL DEFAULT 0 COMMENT '1=批准后追加的行(单独审批)'");
CALL _i9_add_col('payment_request_line','created_by',"BIGINT        NOT NULL");
CALL _i9_sync_col('payment_request_line','created_by',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('payment_request_line','approved_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('payment_request_line','approved_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('payment_request_line','approved_at',"DATETIME      DEFAULT NULL");
CALL _i9_sync_col('payment_request_line','approved_at',"DATETIME","DATETIME      DEFAULT NULL");
CALL _i9_add_col('payment_request_line','deleted',"TINYINT       NOT NULL DEFAULT 0");
CALL _i9_sync_col('payment_request_line','deleted',"TINYINT","TINYINT       NOT NULL DEFAULT 0");
CALL _i9_add_col('payment_request_line','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('payment_request_line','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('payment_request_line','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('payment_request_line','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- settlement
CALL _i9_add_col('settlement','settlement_no',"VARCHAR(30)    NOT NULL COMMENT '结算单号 JS-YYYYMMDD-001'");
CALL _i9_sync_col('settlement','settlement_no',"VARCHAR(30)","VARCHAR(30)    NOT NULL COMMENT '结算单号 JS-YYYYMMDD-001'");
CALL _i9_add_col('settlement','order_id',"BIGINT         NOT NULL");
CALL _i9_sync_col('settlement','order_id',"BIGINT","BIGINT         NOT NULL");
CALL _i9_add_col('settlement','style_no',"VARCHAR(60)    DEFAULT NULL COMMENT '款号(核算口径,来自订单)'");
CALL _i9_sync_col('settlement','style_no',"VARCHAR(60)","VARCHAR(60)    DEFAULT NULL COMMENT '款号(核算口径,来自订单)'");
CALL _i9_add_col('settlement','style_name',"VARCHAR(200)   DEFAULT NULL COMMENT '品名(建单时从订单带出,P2#26)'");
CALL _i9_sync_col('settlement','style_name',"VARCHAR(200)","VARCHAR(200)   DEFAULT NULL COMMENT '品名(建单时从订单带出,P2#26)'");
CALL _i9_add_col('settlement','order_qty',"INT            NOT NULL DEFAULT 0 COMMENT '订单数量(与出货件数对照,P2#26)'");
CALL _i9_sync_col('settlement','order_qty',"INT","INT            NOT NULL DEFAULT 0 COMMENT '订单数量(与出货件数对照,P2#26)'");
CALL _i9_add_col('settlement','shipped_qty',"INT            NOT NULL DEFAULT 0 COMMENT '出货件数(汇总自 order_shipment)'");
CALL _i9_sync_col('settlement','shipped_qty',"INT","INT            NOT NULL DEFAULT 0 COMMENT '出货件数(汇总自 order_shipment)'");
CALL _i9_add_col('settlement','shipment_ids',"VARCHAR(255)   DEFAULT NULL COMMENT '圈定的出货批ID(逗号分隔;空=全量累计,Q18分批结算)'");
CALL _i9_sync_col('settlement','shipment_ids',"VARCHAR(255)","VARCHAR(255)   DEFAULT NULL COMMENT '圈定的出货批ID(逗号分隔;空=全量累计,Q18分批结算)'");
CALL _i9_add_col('settlement','currency',"VARCHAR(5)     NOT NULL DEFAULT 'CNY'");
CALL _i9_sync_col('settlement','currency',"VARCHAR(5)","VARCHAR(5)     NOT NULL DEFAULT 'CNY'");
CALL _i9_add_col('settlement','exchange_rate',"DECIMAL(10,4)  DEFAULT NULL COMMENT '结算汇率'");
CALL _i9_sync_col('settlement','exchange_rate',"DECIMAL(10,4)","DECIMAL(10,4)  DEFAULT NULL COMMENT '结算汇率'");
CALL _i9_add_col('settlement','status',"ENUM('DRAFT','CONFIRMED') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_sync_col('settlement','status',"ENUM('DRAFT','CONFIRMED')","ENUM('DRAFT','CONFIRMED') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_add_col('settlement','cost_sheet_edits',"JSON DEFAULT NULL COMMENT '结算成本表人工核对数据及版本'");
CALL _i9_sync_col('settlement','cost_sheet_edits',"JSON","JSON DEFAULT NULL COMMENT '结算成本表人工核对数据及版本'");
CALL _i9_add_col('settlement','material_estimates',"JSON DEFAULT NULL COMMENT '按订单用料保存的财务预计金额和依据'");
CALL _i9_sync_col('settlement','material_estimates',"JSON","JSON DEFAULT NULL COMMENT '按订单用料保存的财务预计金额和依据'");
CALL _i9_add_col('settlement','material_snapshot',"JSON DEFAULT NULL COMMENT '确认结算时的逐项成本试算快照'");
CALL _i9_sync_col('settlement','material_snapshot',"JSON","JSON DEFAULT NULL COMMENT '确认结算时的逐项成本试算快照'");
CALL _i9_add_col('settlement','goods_amount_tax',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '总货款(含税)'");
CALL _i9_sync_col('settlement','goods_amount_tax',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '总货款(含税)'");
CALL _i9_add_col('settlement','goods_amount_extax',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '总货款(不含税)=含税÷1.13(无票行按含税全额)'");
CALL _i9_sync_col('settlement','goods_amount_extax',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '总货款(不含税)=含税÷1.13(无票行按含税全额)'");
CALL _i9_add_col('settlement','cost_per_unit_tax',"DECIMAL(15,4)  DEFAULT NULL COMMENT '成本单价(含税)=总货款含税÷出货件数'");
CALL _i9_sync_col('settlement','cost_per_unit_tax',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '成本单价(含税)=总货款含税÷出货件数'");
CALL _i9_add_col('settlement','cost_per_unit_extax',"DECIMAL(15,4)  DEFAULT NULL COMMENT '成本单价(不含税)'");
CALL _i9_sync_col('settlement','cost_per_unit_extax',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '成本单价(不含税)'");
CALL _i9_add_col('settlement','invoice_amount_usd',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '发票金额(USD)'");
CALL _i9_sync_col('settlement','invoice_amount_usd',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '发票金额(USD)'");
CALL _i9_add_col('settlement','receipt_usd',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '实际收汇金额(USD)'");
CALL _i9_sync_col('settlement','receipt_usd',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '实际收汇金额(USD)'");
CALL _i9_add_col('settlement','usd_unit_price',"DECIMAL(15,4)  DEFAULT NULL COMMENT '美金单价=发票金额÷出货件数'");
CALL _i9_sync_col('settlement','usd_unit_price',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '美金单价=发票金额÷出货件数'");
CALL _i9_add_col('settlement','freight_fee',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '运杂费(进净利扣减)'");
CALL _i9_sync_col('settlement','freight_fee',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '运杂费(进净利扣减)'");
CALL _i9_add_col('settlement','express_fee',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '快邮费(国际+国内)'");
CALL _i9_sync_col('settlement','express_fee',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '快邮费(国际+国内)'");
CALL _i9_add_col('settlement','sample_fee',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '打样费'");
CALL _i9_sync_col('settlement','sample_fee',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '打样费'");
CALL _i9_add_col('settlement','other_fee',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '其它费用'");
CALL _i9_sync_col('settlement','other_fee',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '其它费用'");
CALL _i9_add_col('settlement','settle_amount',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '结算金额(RMB)=实际收汇×结算汇率'");
CALL _i9_sync_col('settlement','settle_amount',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '结算金额(RMB)=实际收汇×结算汇率'");
CALL _i9_add_col('settlement','finance_fee',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '财务及管理费=结算金额×7%'");
CALL _i9_sync_col('settlement','finance_fee',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '财务及管理费=结算金额×7%'");
CALL _i9_add_col('settlement','gross_profit',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '毛利=结算金额−总货款不含税'");
CALL _i9_sync_col('settlement','gross_profit',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '毛利=结算金额−总货款不含税'");
CALL _i9_add_col('settlement','gross_margin',"DECIMAL(8,2)   DEFAULT NULL COMMENT '毛利率%'");
CALL _i9_sync_col('settlement','gross_margin',"DECIMAL(8,2)","DECIMAL(8,2)   DEFAULT NULL COMMENT '毛利率%'");
CALL _i9_add_col('settlement','breakeven_rate_tax',"DECIMAL(10,4)  DEFAULT NULL COMMENT '保本汇率(含税)=成本单价含税÷美金单价'");
CALL _i9_sync_col('settlement','breakeven_rate_tax',"DECIMAL(10,4)","DECIMAL(10,4)  DEFAULT NULL COMMENT '保本汇率(含税)=成本单价含税÷美金单价'");
CALL _i9_add_col('settlement','breakeven_rate_extax',"DECIMAL(10,4)  DEFAULT NULL COMMENT '保本汇率(不含税)'");
CALL _i9_sync_col('settlement','breakeven_rate_extax',"DECIMAL(10,4)","DECIMAL(10,4)  DEFAULT NULL COMMENT '保本汇率(不含税)'");
CALL _i9_add_col('settlement','unpaid_goods_tax',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '已确认未付对账金额(含税)——不计入总货款,灰显「未付·不计入」'");
CALL _i9_sync_col('settlement','unpaid_goods_tax',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '已确认未付对账金额(含税)——不计入总货款,灰显「未付·不计入」'");
CALL _i9_add_col('settlement','unpaid_count',"INT            NOT NULL DEFAULT 0 COMMENT '已确认未付对账笔数'");
CALL _i9_sync_col('settlement','unpaid_count',"INT","INT            NOT NULL DEFAULT 0 COMMENT '已确认未付对账笔数'");
CALL _i9_add_col('settlement','profit_ready',"TINYINT        NOT NULL DEFAULT 0 COMMENT '1=收汇与汇率齐备,毛利/净利可信(缺值不出误导性负毛利)'");
CALL _i9_sync_col('settlement','profit_ready',"TINYINT","TINYINT        NOT NULL DEFAULT 0 COMMENT '1=收汇与汇率齐备,毛利/净利可信(缺值不出误导性负毛利)'");
CALL _i9_add_col('settlement','needs_recalc',"TINYINT        NOT NULL DEFAULT 0 COMMENT '1=已确认后上游变更,待重算(软锁提示,P2#22)'");
CALL _i9_sync_col('settlement','needs_recalc',"TINYINT","TINYINT        NOT NULL DEFAULT 0 COMMENT '1=已确认后上游变更,待重算(软锁提示,P2#22)'");
CALL _i9_add_col('settlement','tax_refund',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '出口退税(可退税不含税采购额×退税率,自动测算)'");
CALL _i9_sync_col('settlement','tax_refund',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '出口退税(可退税不含税采购额×退税率,自动测算)'");
CALL _i9_add_col('settlement','refund_estimate',"DECIMAL(15,4) DEFAULT NULL COMMENT '首次实际到账前的预估，历史未留存为空'");
CALL _i9_sync_col('settlement','refund_estimate',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '首次实际到账前的预估，历史未留存为空'");
CALL _i9_add_col('settlement','final_profit',"DECIMAL(15,4) DEFAULT NULL COMMENT '财务核定含实到退税净利'");
CALL _i9_sync_col('settlement','final_profit',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '财务核定含实到退税净利'");
CALL _i9_add_col('settlement','profit_reviewed_by',"BIGINT DEFAULT NULL");
CALL _i9_sync_col('settlement','profit_reviewed_by',"BIGINT","BIGINT DEFAULT NULL");
CALL _i9_add_col('settlement','profit_reviewed_at',"DATETIME DEFAULT NULL");
CALL _i9_sync_col('settlement','profit_reviewed_at',"DATETIME","DATETIME DEFAULT NULL");
CALL _i9_add_col('settlement','refund_status',"VARCHAR(20)    NOT NULL DEFAULT 'ESTIMATED' COMMENT '退税状态:ESTIMATED预估/RECEIVED到账'");
CALL _i9_sync_col('settlement','refund_status',"VARCHAR(20)","VARCHAR(20)    NOT NULL DEFAULT 'ESTIMATED' COMMENT '退税状态:ESTIMATED预估/RECEIVED到账'");
CALL _i9_add_col('settlement','customer_name',"VARCHAR(100)   DEFAULT NULL COMMENT '中间商客户(利润按客户维度汇总)'");
CALL _i9_sync_col('settlement','customer_name',"VARCHAR(100)","VARCHAR(100)   DEFAULT NULL COMMENT '中间商客户(利润按客户维度汇总)'");
CALL _i9_add_col('settlement','net_profit',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '净利(含退税)=净利+退税'");
CALL _i9_sync_col('settlement','net_profit',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '净利(含退税)=净利+退税'");
CALL _i9_add_col('settlement','net_profit_ex_refund',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '净利(不含退税)=毛利−期间费用−财务费7%'");
CALL _i9_sync_col('settlement','net_profit_ex_refund',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '净利(不含退税)=毛利−期间费用−财务费7%'");
CALL _i9_add_col('settlement','revenue',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '兼容列=结算金额'");
CALL _i9_sync_col('settlement','revenue',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '兼容列=结算金额'");
CALL _i9_add_col('settlement','total_cost',"DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '兼容列=总货款含税'");
CALL _i9_sync_col('settlement','total_cost',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL DEFAULT 0 COMMENT '兼容列=总货款含税'");
CALL _i9_add_col('settlement','cost_per_unit',"DECIMAL(15,4)  DEFAULT NULL COMMENT '兼容列=不含税成本单价'");
CALL _i9_sync_col('settlement','cost_per_unit',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '兼容列=不含税成本单价'");
CALL _i9_add_col('settlement','description',"VARCHAR(255)   DEFAULT NULL");
CALL _i9_sync_col('settlement','description',"VARCHAR(255)","VARCHAR(255)   DEFAULT NULL");
CALL _i9_add_col('settlement','created_by',"BIGINT         DEFAULT NULL");
CALL _i9_sync_col('settlement','created_by',"BIGINT","BIGINT         DEFAULT NULL");
CALL _i9_add_col('settlement','confirmed_at',"DATETIME       DEFAULT NULL");
CALL _i9_sync_col('settlement','confirmed_at',"DATETIME","DATETIME       DEFAULT NULL");
CALL _i9_add_col('settlement','deleted',"TINYINT        NOT NULL DEFAULT 0");
CALL _i9_sync_col('settlement','deleted',"TINYINT","TINYINT        NOT NULL DEFAULT 0");
CALL _i9_add_col('settlement','created_at',"DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('settlement','created_at',"DATETIME","DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('settlement','updated_at',"DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('settlement','updated_at',"DATETIME","DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_add_col('settlement','company_id',"BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");
CALL _i9_sync_col('settlement','company_id',"BIGINT","BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");
CALL _i9_add_col('settlement','settlement_scope',"VARCHAR(20) NOT NULL DEFAULT 'SINGLE' COMMENT '结算范围：SINGLE单主体 / CROSS_COMPANY跨公司合并'");
CALL _i9_sync_col('settlement','settlement_scope',"VARCHAR(20)","VARCHAR(20) NOT NULL DEFAULT 'SINGLE' COMMENT '结算范围：SINGLE单主体 / CROSS_COMPANY跨公司合并'");
CALL _i9_add_col('settlement','cost_company_id',"BIGINT DEFAULT NULL COMMENT '跨公司合并结算的成本主体(company_profile.id)'");
CALL _i9_sync_col('settlement','cost_company_id',"BIGINT","BIGINT DEFAULT NULL COMMENT '跨公司合并结算的成本主体(company_profile.id)'");
CALL _i9_add_col('settlement','cross_options',"JSON DEFAULT NULL COMMENT '跨公司补选合同、往来确认及逐笔折算依据'");
CALL _i9_sync_col('settlement','cross_options',"JSON","JSON DEFAULT NULL COMMENT '跨公司补选合同、往来确认及逐笔折算依据'");

-- settlement_refund_entry
CALL _i9_add_col('settlement_refund_entry','settlement_id',"BIGINT NOT NULL");
CALL _i9_sync_col('settlement_refund_entry','settlement_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('settlement_refund_entry','request_key',"VARCHAR(64) NOT NULL");
CALL _i9_sync_col('settlement_refund_entry','request_key',"VARCHAR(64)","VARCHAR(64) NOT NULL");
CALL _i9_add_col('settlement_refund_entry','mode',"VARCHAR(12) NOT NULL");
CALL _i9_sync_col('settlement_refund_entry','mode',"VARCHAR(12)","VARCHAR(12) NOT NULL");
CALL _i9_add_col('settlement_refund_entry','amount',"DECIMAL(15,4) NOT NULL");
CALL _i9_sync_col('settlement_refund_entry','amount',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL");
CALL _i9_add_col('settlement_refund_entry','received_date',"DATE NOT NULL");
CALL _i9_sync_col('settlement_refund_entry','received_date',"DATE","DATE NOT NULL");
CALL _i9_add_col('settlement_refund_entry','bank_ref',"VARCHAR(100) DEFAULT NULL");
CALL _i9_sync_col('settlement_refund_entry','bank_ref',"VARCHAR(100)","VARCHAR(100) DEFAULT NULL");
CALL _i9_add_col('settlement_refund_entry','proof_url',"VARCHAR(500) DEFAULT NULL");
CALL _i9_sync_col('settlement_refund_entry','proof_url',"VARCHAR(500)","VARCHAR(500) DEFAULT NULL");
CALL _i9_add_col('settlement_refund_entry','complete',"TINYINT NOT NULL DEFAULT 0");
CALL _i9_sync_col('settlement_refund_entry','complete',"TINYINT","TINYINT NOT NULL DEFAULT 0");
CALL _i9_add_col('settlement_refund_entry','created_by',"BIGINT NOT NULL");
CALL _i9_sync_col('settlement_refund_entry','created_by',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('settlement_refund_entry','created_at',"DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('settlement_refund_entry','created_at',"DATETIME","DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- invoice_check_document
CALL _i9_add_col('invoice_check_document','invoice_id',"BIGINT NOT NULL");
CALL _i9_sync_col('invoice_check_document','invoice_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('invoice_check_document','kind',"VARCHAR(32) NOT NULL");
CALL _i9_sync_col('invoice_check_document','kind',"VARCHAR(32)","VARCHAR(32) NOT NULL");
CALL _i9_add_col('invoice_check_document','file_url',"VARCHAR(512) NOT NULL");
CALL _i9_sync_col('invoice_check_document','file_url',"VARCHAR(512)","VARCHAR(512) NOT NULL");
CALL _i9_add_col('invoice_check_document','original_name',"VARCHAR(255) NOT NULL");
CALL _i9_sync_col('invoice_check_document','original_name',"VARCHAR(255)","VARCHAR(255) NOT NULL");
CALL _i9_add_col('invoice_check_document','created_by',"BIGINT NOT NULL");
CALL _i9_sync_col('invoice_check_document','created_by',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('invoice_check_document','created_at',"DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('invoice_check_document','created_at',"DATETIME","DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- settlement_cost
CALL _i9_add_col('settlement_cost','settlement_id',"BIGINT         NOT NULL");
CALL _i9_sync_col('settlement_cost','settlement_id',"BIGINT","BIGINT         NOT NULL");
CALL _i9_add_col('settlement_cost','cost_name',"VARCHAR(100)   NOT NULL COMMENT '成本项名称'");
CALL _i9_sync_col('settlement_cost','cost_name',"VARCHAR(100)","VARCHAR(100)   NOT NULL COMMENT '成本项名称'");
CALL _i9_add_col('settlement_cost','amount',"DECIMAL(15,4)  NOT NULL COMMENT '金额'");
CALL _i9_sync_col('settlement_cost','amount',"DECIMAL(15,4)","DECIMAL(15,4)  NOT NULL COMMENT '金额'");
CALL _i9_add_col('settlement_cost','has_invoice',"TINYINT        NOT NULL DEFAULT 1 COMMENT '1=有票 0=无票'");
CALL _i9_sync_col('settlement_cost','has_invoice',"TINYINT","TINYINT        NOT NULL DEFAULT 1 COMMENT '1=有票 0=无票'");
CALL _i9_add_col('settlement_cost','tax_rate',"DECIMAL(5,2)   NOT NULL DEFAULT 13 COMMENT '该行税率%(有票按此换不含税)'");
CALL _i9_sync_col('settlement_cost','tax_rate',"DECIMAL(5,2)","DECIMAL(5,2)   NOT NULL DEFAULT 13 COMMENT '该行税率%(有票按此换不含税)'");
CALL _i9_add_col('settlement_cost','reconcile_no',"VARCHAR(30)    DEFAULT NULL COMMENT '来源对账单号(AUTO行)'");
CALL _i9_sync_col('settlement_cost','reconcile_no',"VARCHAR(30)","VARCHAR(30)    DEFAULT NULL COMMENT '来源对账单号(AUTO行)'");
CALL _i9_add_col('settlement_cost','supplier_name',"VARCHAR(100)   DEFAULT NULL COMMENT '供应商(AUTO行)'");
CALL _i9_sync_col('settlement_cost','supplier_name',"VARCHAR(100)","VARCHAR(100)   DEFAULT NULL COMMENT '供应商(AUTO行)'");
CALL _i9_add_col('settlement_cost','pay_status',"VARCHAR(20)    DEFAULT NULL COMMENT '付款状态 PAID=已付 CONFIRMED=已确认未付'");
CALL _i9_sync_col('settlement_cost','pay_status',"VARCHAR(20)","VARCHAR(20)    DEFAULT NULL COMMENT '付款状态 PAID=已付 CONFIRMED=已确认未付'");
CALL _i9_add_col('settlement_cost','qty',"DECIMAL(15,4)  DEFAULT NULL COMMENT '实发数(对账批次合计,P2#26)'");
CALL _i9_sync_col('settlement_cost','qty',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '实发数(对账批次合计,P2#26)'");
CALL _i9_add_col('settlement_cost','unit_price',"DECIMAL(15,4)  DEFAULT NULL COMMENT '加权单价=金额/实发数(P2#26)'");
CALL _i9_sync_col('settlement_cost','unit_price',"DECIMAL(15,4)","DECIMAL(15,4)  DEFAULT NULL COMMENT '加权单价=金额/实发数(P2#26)'");
CALL _i9_add_col('settlement_cost','source',"VARCHAR(10)    NOT NULL DEFAULT 'MANUAL' COMMENT 'AUTO=对账汇总快照 MANUAL=手工行'");
CALL _i9_sync_col('settlement_cost','source',"VARCHAR(10)","VARCHAR(10)    NOT NULL DEFAULT 'MANUAL' COMMENT 'AUTO=对账汇总快照 MANUAL=手工行'");
CALL _i9_add_col('settlement_cost','included',"TINYINT        NOT NULL DEFAULT 1 COMMENT '1=计入总货款 0=未付不计入(灰显)'");
CALL _i9_sync_col('settlement_cost','included',"TINYINT","TINYINT        NOT NULL DEFAULT 1 COMMENT '1=计入总货款 0=未付不计入(灰显)'");
CALL _i9_add_col('settlement_cost','created_at',"DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('settlement_cost','created_at',"DATETIME","DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- settlement_receipt
CALL _i9_add_col('settlement_receipt','settlement_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('settlement_receipt','settlement_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('settlement_receipt','amount',"DECIMAL(15,4) NOT NULL COMMENT '收款金额'");
CALL _i9_sync_col('settlement_receipt','amount',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL COMMENT '收款金额'");
CALL _i9_add_col('settlement_receipt','receipt_date',"DATE          NOT NULL COMMENT '收款日期'");
CALL _i9_sync_col('settlement_receipt','receipt_date',"DATE","DATE          NOT NULL COMMENT '收款日期'");
CALL _i9_add_col('settlement_receipt','exchange_rate',"DECIMAL(10,4) DEFAULT NULL COMMENT '该笔收汇汇率(银行水单带入,逐笔×汇率)'");
CALL _i9_sync_col('settlement_receipt','exchange_rate',"DECIMAL(10,4)","DECIMAL(10,4) DEFAULT NULL COMMENT '该笔收汇汇率(银行水单带入,逐笔×汇率)'");
CALL _i9_add_col('settlement_receipt','slip_url',"VARCHAR(500)  DEFAULT NULL COMMENT '银行水单'");
CALL _i9_sync_col('settlement_receipt','slip_url',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL COMMENT '银行水单'");
CALL _i9_add_col('settlement_receipt','source',"VARCHAR(10)   NOT NULL DEFAULT 'MANUAL' COMMENT 'MANUAL=手录 INVOICE=从出口发票分摊同步(Q12)'");
CALL _i9_sync_col('settlement_receipt','source',"VARCHAR(10)","VARCHAR(10)   NOT NULL DEFAULT 'MANUAL' COMMENT 'MANUAL=手录 INVOICE=从出口发票分摊同步(Q12)'");
CALL _i9_add_col('settlement_receipt','invoice_no',"VARCHAR(50)   DEFAULT NULL COMMENT '来源出口发票号(INVOICE行)'");
CALL _i9_sync_col('settlement_receipt','invoice_no',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL COMMENT '来源出口发票号(INVOICE行)'");
CALL _i9_add_col('settlement_receipt','source_receipt_id',"BIGINT DEFAULT NULL COMMENT '明确选择的出口收汇记录'");
CALL _i9_sync_col('settlement_receipt','source_receipt_id',"BIGINT","BIGINT DEFAULT NULL COMMENT '明确选择的出口收汇记录'");
CALL _i9_add_col('settlement_receipt','remark',"VARCHAR(255)  DEFAULT NULL");
CALL _i9_sync_col('settlement_receipt','remark',"VARCHAR(255)","VARCHAR(255)  DEFAULT NULL");
CALL _i9_add_col('settlement_receipt','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('settlement_receipt','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- company_file_transfer
CALL _i9_add_col('company_file_transfer','relative_path',"VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL");
CALL _i9_sync_col('company_file_transfer','relative_path',"VARCHAR(255)","VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL");
CALL _i9_add_col('company_file_transfer','revision',"BIGINT NOT NULL");
CALL _i9_sync_col('company_file_transfer','revision',"BIGINT","BIGINT NOT NULL");

-- export_invoice
CALL _i9_add_col('export_invoice','invoice_no',"VARCHAR(50)   NOT NULL COMMENT '出口发票号'");
CALL _i9_sync_col('export_invoice','invoice_no',"VARCHAR(50)","VARCHAR(50)   NOT NULL COMMENT '出口发票号'");
CALL _i9_add_col('export_invoice','source_url',"VARCHAR(512) DEFAULT NULL COMMENT '出口发票原件私有附件'");
CALL _i9_sync_col('export_invoice','source_url',"VARCHAR(512)","VARCHAR(512) DEFAULT NULL COMMENT '出口发票原件私有附件'");
CALL _i9_add_col('export_invoice','invoice_date',"DATE          DEFAULT NULL");
CALL _i9_sync_col('export_invoice','invoice_date',"DATE","DATE          DEFAULT NULL");
CALL _i9_add_col('export_invoice','etd',"DATE         DEFAULT NULL COMMENT '预计开船日期'");
CALL _i9_sync_col('export_invoice','etd',"DATE","DATE         DEFAULT NULL COMMENT '预计开船日期'");
CALL _i9_add_col('export_invoice','deposit_rate',"DECIMAL(5,2) DEFAULT NULL COMMENT '约定预付款比例(%)'");
CALL _i9_sync_col('export_invoice','deposit_rate',"DECIMAL(5,2)","DECIMAL(5,2) DEFAULT NULL COMMENT '约定预付款比例(%)'");
CALL _i9_add_col('export_invoice','currency',"VARCHAR(5)    NOT NULL DEFAULT 'USD'");
CALL _i9_sync_col('export_invoice','currency',"VARCHAR(5)","VARCHAR(5)    NOT NULL DEFAULT 'USD'");
CALL _i9_add_col('export_invoice','total_amount',"DECIMAL(15,4) NOT NULL DEFAULT 0 COMMENT '发票总额(=Σ款项行,拼柜一票多款)'");
CALL _i9_sync_col('export_invoice','total_amount',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL DEFAULT 0 COMMENT '发票总额(=Σ款项行,拼柜一票多款)'");
CALL _i9_add_col('export_invoice','customer_name',"VARCHAR(100)  DEFAULT NULL COMMENT '抬头客户'");
CALL _i9_sync_col('export_invoice','customer_name',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '抬头客户'");
CALL _i9_add_col('export_invoice','customer_id',"BIGINT        DEFAULT NULL COMMENT '客户（#76 按客户应收；不选时按款项行订单的客户带出）'");
CALL _i9_sync_col('export_invoice','customer_id',"BIGINT","BIGINT        DEFAULT NULL COMMENT '客户（#76 按客户应收；不选时按款项行订单的客户带出）'");
CALL _i9_add_col('export_invoice','remark',"VARCHAR(255)  DEFAULT NULL");
CALL _i9_sync_col('export_invoice','remark',"VARCHAR(255)","VARCHAR(255)  DEFAULT NULL");
CALL _i9_add_col('export_invoice','created_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('export_invoice','created_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('export_invoice','deleted',"TINYINT       NOT NULL DEFAULT 0");
CALL _i9_sync_col('export_invoice','deleted',"TINYINT","TINYINT       NOT NULL DEFAULT 0");
CALL _i9_add_col('export_invoice','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('export_invoice','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('export_invoice','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('export_invoice','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_add_col('export_invoice','company_id',"BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");
CALL _i9_sync_col('export_invoice','company_id',"BIGINT","BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");

-- export_tax_declaration
CALL _i9_add_col('export_tax_declaration','declaration_no',"VARCHAR(21) NOT NULL");
CALL _i9_sync_col('export_tax_declaration','declaration_no',"VARCHAR(21)","VARCHAR(21) NOT NULL");
CALL _i9_add_col('export_tax_declaration','company_id',"BIGINT NOT NULL");
CALL _i9_sync_col('export_tax_declaration','company_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('export_tax_declaration','contract_no',"VARCHAR(100) NOT NULL");
CALL _i9_sync_col('export_tax_declaration','contract_no',"VARCHAR(100)","VARCHAR(100) NOT NULL");
CALL _i9_add_col('export_tax_declaration','export_date',"DATE NOT NULL");
CALL _i9_sync_col('export_tax_declaration','export_date',"DATE","DATE NOT NULL");
CALL _i9_add_col('export_tax_declaration','source_values',"JSON NOT NULL COMMENT '税务原表全部二十一栏'");
CALL _i9_sync_col('export_tax_declaration','source_values',"JSON","JSON NOT NULL COMMENT '税务原表全部二十一栏'");
CALL _i9_add_col('export_tax_declaration','source_file',"VARCHAR(255) NOT NULL");
CALL _i9_sync_col('export_tax_declaration','source_file',"VARCHAR(255)","VARCHAR(255) NOT NULL");
CALL _i9_add_col('export_tax_declaration','file_date',"DATE DEFAULT NULL COMMENT '税务下载文件名中的日期'");
CALL _i9_sync_col('export_tax_declaration','file_date',"DATE","DATE DEFAULT NULL COMMENT '税务下载文件名中的日期'");
CALL _i9_add_col('export_tax_declaration','imported_by',"BIGINT NOT NULL");
CALL _i9_sync_col('export_tax_declaration','imported_by',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('export_tax_declaration','imported_at',"DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('export_tax_declaration','imported_at',"DATETIME","DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- domestic_invoice
CALL _i9_add_col('domestic_invoice','company_id',"BIGINT NOT NULL");
CALL _i9_sync_col('domestic_invoice','company_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('domestic_invoice','invoice_no',"VARCHAR(40) NOT NULL");
CALL _i9_sync_col('domestic_invoice','invoice_no',"VARCHAR(40)","VARCHAR(40) NOT NULL");
CALL _i9_add_col('domestic_invoice','buyer',"VARCHAR(200) NOT NULL");
CALL _i9_sync_col('domestic_invoice','buyer',"VARCHAR(200)","VARCHAR(200) NOT NULL");
CALL _i9_add_col('domestic_invoice','buyer_tax_no',"VARCHAR(30) DEFAULT NULL");
CALL _i9_sync_col('domestic_invoice','buyer_tax_no',"VARCHAR(30)","VARCHAR(30) DEFAULT NULL");
CALL _i9_add_col('domestic_invoice','issued_on',"DATE NOT NULL");
CALL _i9_sync_col('domestic_invoice','issued_on',"DATE","DATE NOT NULL");
CALL _i9_add_col('domestic_invoice','amount',"DECIMAL(15,2) NOT NULL");
CALL _i9_sync_col('domestic_invoice','amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL");
CALL _i9_add_col('domestic_invoice','remark',"VARCHAR(500) DEFAULT NULL");
CALL _i9_sync_col('domestic_invoice','remark',"VARCHAR(500)","VARCHAR(500) DEFAULT NULL");
CALL _i9_add_col('domestic_invoice','created_by',"BIGINT NOT NULL");
CALL _i9_sync_col('domestic_invoice','created_by',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('domestic_invoice','created_at',"DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('domestic_invoice','created_at',"DATETIME","DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- domestic_invoice_order
CALL _i9_add_col('domestic_invoice_order','invoice_id',"BIGINT NOT NULL");
CALL _i9_sync_col('domestic_invoice_order','invoice_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('domestic_invoice_order','order_id',"BIGINT NOT NULL");
CALL _i9_sync_col('domestic_invoice_order','order_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('domestic_invoice_order','linked_by',"BIGINT NOT NULL");
CALL _i9_sync_col('domestic_invoice_order','linked_by',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('domestic_invoice_order','linked_at',"DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('domestic_invoice_order','linked_at',"DATETIME","DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- domestic_receipt
CALL _i9_add_col('domestic_receipt','company_id',"BIGINT NOT NULL");
CALL _i9_sync_col('domestic_receipt','company_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('domestic_receipt','invoice_id',"BIGINT NOT NULL");
CALL _i9_sync_col('domestic_receipt','invoice_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('domestic_receipt','bank_ref',"VARCHAR(100) NOT NULL");
CALL _i9_sync_col('domestic_receipt','bank_ref',"VARCHAR(100)","VARCHAR(100) NOT NULL");
CALL _i9_add_col('domestic_receipt','amount',"DECIMAL(15,2) NOT NULL");
CALL _i9_sync_col('domestic_receipt','amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL");
CALL _i9_add_col('domestic_receipt','received_on',"DATE NOT NULL");
CALL _i9_sync_col('domestic_receipt','received_on',"DATE","DATE NOT NULL");
CALL _i9_add_col('domestic_receipt','export_invoice_id',"BIGINT NULL COMMENT '财务指定的出口应收'");
CALL _i9_sync_col('domestic_receipt','export_invoice_id',"BIGINT","BIGINT NULL COMMENT '财务指定的出口应收'");
CALL _i9_add_col('domestic_receipt','offset_usd',"DECIMAL(15,2) NULL COMMENT '实收当笔人工抵减美元，不是收汇'");
CALL _i9_sync_col('domestic_receipt','offset_usd',"DECIMAL(15,2)","DECIMAL(15,2) NULL COMMENT '实收当笔人工抵减美元，不是收汇'");
CALL _i9_add_col('domestic_receipt','order_allocations',"JSON NULL COMMENT '按订单分配的实收人民币和抵减美元'");
CALL _i9_sync_col('domestic_receipt','order_allocations',"JSON","JSON NULL COMMENT '按订单分配的实收人民币和抵减美元'");
CALL _i9_add_col('domestic_receipt','created_by',"BIGINT NOT NULL");
CALL _i9_sync_col('domestic_receipt','created_by',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('domestic_receipt','created_at',"DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('domestic_receipt','created_at',"DATETIME","DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('domestic_receipt','voided_by',"BIGINT DEFAULT NULL");
CALL _i9_sync_col('domestic_receipt','voided_by',"BIGINT","BIGINT DEFAULT NULL");
CALL _i9_add_col('domestic_receipt','voided_at',"DATETIME DEFAULT NULL");
CALL _i9_sync_col('domestic_receipt','voided_at',"DATETIME","DATETIME DEFAULT NULL");

-- export_invoice_item
CALL _i9_add_col('export_invoice_item','invoice_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('export_invoice_item','invoice_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('export_invoice_item','order_id',"BIGINT        DEFAULT NULL COMMENT '关联订单(结算按订单拉收汇)'");
CALL _i9_sync_col('export_invoice_item','order_id',"BIGINT","BIGINT        DEFAULT NULL COMMENT '关联订单(结算按订单拉收汇)'");
CALL _i9_add_col('export_invoice_item','style_no',"VARCHAR(60)   DEFAULT NULL COMMENT '款号'");
CALL _i9_sync_col('export_invoice_item','style_no',"VARCHAR(60)","VARCHAR(60)   DEFAULT NULL COMMENT '款号'");
CALL _i9_add_col('export_invoice_item','po_no',"VARCHAR(100)  DEFAULT NULL COMMENT '本次发票的客户PO号'");
CALL _i9_sync_col('export_invoice_item','po_no',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '本次发票的客户PO号'");
CALL _i9_add_col('export_invoice_item','bds_order_no',"VARCHAR(100) DEFAULT NULL COMMENT '本次发票的BDS订单号'");
CALL _i9_sync_col('export_invoice_item','bds_order_no',"VARCHAR(100)","VARCHAR(100) DEFAULT NULL COMMENT '本次发票的BDS订单号'");
CALL _i9_add_col('export_invoice_item','quantity',"INT           DEFAULT NULL COMMENT '本票件数'");
CALL _i9_sync_col('export_invoice_item','quantity',"INT","INT           DEFAULT NULL COMMENT '本票件数'");
CALL _i9_add_col('export_invoice_item','unit_price',"DECIMAL(15,4) DEFAULT NULL COMMENT '客人单价(发票币种)'");
CALL _i9_sync_col('export_invoice_item','unit_price',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '客人单价(发票币种)'");
CALL _i9_add_col('export_invoice_item','freight',"DECIMAL(15,4) DEFAULT NULL COMMENT '运费(发票币种)'");
CALL _i9_sync_col('export_invoice_item','freight',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '运费(发票币种)'");
CALL _i9_add_col('export_invoice_item','amount',"DECIMAL(15,4) NOT NULL COMMENT '该款发票金额(拼柜分摊基数,Q3)'");
CALL _i9_sync_col('export_invoice_item','amount',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL COMMENT '该款发票金额(拼柜分摊基数,Q3)'");

-- invoice_receipt
CALL _i9_add_col('invoice_receipt','invoice_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('invoice_receipt','invoice_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('invoice_receipt','amount',"DECIMAL(15,4) NOT NULL COMMENT '该笔收汇金额(USD)'");
CALL _i9_sync_col('invoice_receipt','amount',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL COMMENT '该笔收汇金额(USD)'");
CALL _i9_add_col('invoice_receipt','receipt_type',"VARCHAR(12)   NOT NULL DEFAULT 'GENERAL' COMMENT '收汇类型：普通、预付款、尾款'");
CALL _i9_sync_col('invoice_receipt','receipt_type',"VARCHAR(12)","VARCHAR(12)   NOT NULL DEFAULT 'GENERAL' COMMENT '收汇类型：普通、预付款、尾款'");
CALL _i9_add_col('invoice_receipt','conversion_amount',"DECIMAL(15,4) DEFAULT NULL COMMENT '结汇外币金额'");
CALL _i9_sync_col('invoice_receipt','conversion_amount',"DECIMAL(15,4)","DECIMAL(15,4) DEFAULT NULL COMMENT '结汇外币金额'");
CALL _i9_add_col('invoice_receipt','conversion_rate',"DECIMAL(10,4) DEFAULT NULL COMMENT '银行结汇汇率'");
CALL _i9_sync_col('invoice_receipt','conversion_rate',"DECIMAL(10,4)","DECIMAL(10,4) DEFAULT NULL COMMENT '银行结汇汇率'");
CALL _i9_add_col('invoice_receipt','conversion_date',"DATE          DEFAULT NULL COMMENT '结汇日期'");
CALL _i9_sync_col('invoice_receipt','conversion_date',"DATE","DATE          DEFAULT NULL COMMENT '结汇日期'");
CALL _i9_add_col('invoice_receipt','available_cny',"DECIMAL(15,2) DEFAULT NULL COMMENT '银行实际可用人民币'");
CALL _i9_sync_col('invoice_receipt','available_cny',"DECIMAL(15,2)","DECIMAL(15,2) DEFAULT NULL COMMENT '银行实际可用人民币'");
CALL _i9_add_col('invoice_receipt','exchange_rate',"DECIMAL(10,4) DEFAULT NULL COMMENT '该笔汇率(水单)'");
CALL _i9_sync_col('invoice_receipt','exchange_rate',"DECIMAL(10,4)","DECIMAL(10,4) DEFAULT NULL COMMENT '该笔汇率(水单)'");
CALL _i9_add_col('invoice_receipt','receipt_date',"DATE          NOT NULL");
CALL _i9_sync_col('invoice_receipt','receipt_date',"DATE","DATE          NOT NULL");
CALL _i9_add_col('invoice_receipt','slip_url',"VARCHAR(500)  DEFAULT NULL COMMENT '银行水单'");
CALL _i9_sync_col('invoice_receipt','slip_url',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL COMMENT '银行水单'");
CALL _i9_add_col('invoice_receipt','remark',"VARCHAR(255)  DEFAULT NULL");
CALL _i9_sync_col('invoice_receipt','remark',"VARCHAR(255)","VARCHAR(255)  DEFAULT NULL");
CALL _i9_add_col('invoice_receipt','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('invoice_receipt','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- invoice_receipt_fee
CALL _i9_add_col('invoice_receipt_fee','invoice_id',"BIGINT NOT NULL");
CALL _i9_sync_col('invoice_receipt_fee','invoice_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('invoice_receipt_fee','receipt_id',"BIGINT NOT NULL");
CALL _i9_sync_col('invoice_receipt_fee','receipt_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('invoice_receipt_fee','fee_type',"VARCHAR(20) NOT NULL");
CALL _i9_sync_col('invoice_receipt_fee','fee_type',"VARCHAR(20)","VARCHAR(20) NOT NULL");
CALL _i9_add_col('invoice_receipt_fee','amount',"DECIMAL(15,4) NOT NULL");
CALL _i9_sync_col('invoice_receipt_fee','amount',"DECIMAL(15,4)","DECIMAL(15,4) NOT NULL");
CALL _i9_add_col('invoice_receipt_fee','payer',"VARCHAR(12) NOT NULL");
CALL _i9_sync_col('invoice_receipt_fee','payer',"VARCHAR(12)","VARCHAR(12) NOT NULL");
CALL _i9_add_col('invoice_receipt_fee','status',"VARCHAR(12) NOT NULL");
CALL _i9_sync_col('invoice_receipt_fee','status',"VARCHAR(12)","VARCHAR(12) NOT NULL");
CALL _i9_add_col('invoice_receipt_fee','proof_ref',"VARCHAR(100) DEFAULT NULL");
CALL _i9_sync_col('invoice_receipt_fee','proof_ref',"VARCHAR(100)","VARCHAR(100) DEFAULT NULL");
CALL _i9_add_col('invoice_receipt_fee','revision',"INT NOT NULL DEFAULT 1");
CALL _i9_sync_col('invoice_receipt_fee','revision',"INT","INT NOT NULL DEFAULT 1");
CALL _i9_add_col('invoice_receipt_fee','updated_by',"BIGINT NOT NULL");
CALL _i9_sync_col('invoice_receipt_fee','updated_by',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('invoice_receipt_fee','reviewed_at',"DATETIME DEFAULT NULL");
CALL _i9_sync_col('invoice_receipt_fee','reviewed_at',"DATETIME","DATETIME DEFAULT NULL");

-- order_revision
CALL _i9_add_col('order_revision','order_id',"BIGINT NOT NULL");
CALL _i9_sync_col('order_revision','order_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('order_revision','company_id',"BIGINT DEFAULT NULL");
CALL _i9_sync_col('order_revision','company_id',"BIGINT","BIGINT DEFAULT NULL");
CALL _i9_add_col('order_revision','actor_id',"BIGINT NOT NULL");
CALL _i9_sync_col('order_revision','actor_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('order_revision','state',"VARCHAR(16) NOT NULL");
CALL _i9_sync_col('order_revision','state',"VARCHAR(16)","VARCHAR(16) NOT NULL");
CALL _i9_add_col('order_revision','details',"JSON NOT NULL");
CALL _i9_sync_col('order_revision','details',"JSON","JSON NOT NULL");
CALL _i9_add_col('order_revision','reviewer_id',"BIGINT DEFAULT NULL");
CALL _i9_sync_col('order_revision','reviewer_id',"BIGINT","BIGINT DEFAULT NULL");
CALL _i9_add_col('order_revision','created_at',"DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('order_revision','created_at',"DATETIME","DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('order_revision','reviewed_at',"DATETIME DEFAULT NULL");
CALL _i9_sync_col('order_revision','reviewed_at',"DATETIME","DATETIME DEFAULT NULL");

-- contract_revision
CALL _i9_add_col('contract_revision','contract_id',"BIGINT NOT NULL");
CALL _i9_sync_col('contract_revision','contract_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('contract_revision','company_id',"BIGINT DEFAULT NULL");
CALL _i9_sync_col('contract_revision','company_id',"BIGINT","BIGINT DEFAULT NULL");
CALL _i9_add_col('contract_revision','actor_id',"BIGINT NOT NULL");
CALL _i9_sync_col('contract_revision','actor_id',"BIGINT","BIGINT NOT NULL");
CALL _i9_add_col('contract_revision','state',"VARCHAR(16) NOT NULL");
CALL _i9_sync_col('contract_revision','state',"VARCHAR(16)","VARCHAR(16) NOT NULL");
CALL _i9_add_col('contract_revision','reason',"VARCHAR(300) NOT NULL");
CALL _i9_sync_col('contract_revision','reason',"VARCHAR(300)","VARCHAR(300) NOT NULL");
CALL _i9_add_col('contract_revision','sync_unreconciled_shipments',"TINYINT NOT NULL DEFAULT 1");
CALL _i9_sync_col('contract_revision','sync_unreconciled_shipments',"TINYINT","TINYINT NOT NULL DEFAULT 1");
CALL _i9_add_col('contract_revision','details',"JSON NOT NULL");
CALL _i9_sync_col('contract_revision','details',"JSON","JSON NOT NULL");
CALL _i9_add_col('contract_revision','reviewer_id',"BIGINT DEFAULT NULL");
CALL _i9_sync_col('contract_revision','reviewer_id',"BIGINT","BIGINT DEFAULT NULL");
CALL _i9_add_col('contract_revision','review_remark',"VARCHAR(300) DEFAULT NULL");
CALL _i9_sync_col('contract_revision','review_remark',"VARCHAR(300)","VARCHAR(300) DEFAULT NULL");
CALL _i9_add_col('contract_revision','created_at',"DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('contract_revision','created_at',"DATETIME","DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('contract_revision','reviewed_at',"DATETIME DEFAULT NULL");
CALL _i9_sync_col('contract_revision','reviewed_at',"DATETIME","DATETIME DEFAULT NULL");

-- change_log
CALL _i9_add_col('change_log','biz_type',"VARCHAR(20)  NOT NULL COMMENT 'QUOTE/ORDER/CONTRACT/SETTLEMENT'");
CALL _i9_sync_col('change_log','biz_type',"VARCHAR(20)","VARCHAR(20)  NOT NULL COMMENT 'QUOTE/ORDER/CONTRACT/SETTLEMENT'");
CALL _i9_add_col('change_log','biz_id',"BIGINT       NOT NULL");
CALL _i9_sync_col('change_log','biz_id',"BIGINT","BIGINT       NOT NULL");
CALL _i9_add_col('change_log','field',"VARCHAR(50)  NOT NULL COMMENT '字段名或事件(RECALC/REOPEN)'");
CALL _i9_sync_col('change_log','field',"VARCHAR(50)","VARCHAR(50)  NOT NULL COMMENT '字段名或事件(RECALC/REOPEN)'");
CALL _i9_add_col('change_log','old_value',"VARCHAR(500) DEFAULT NULL");
CALL _i9_sync_col('change_log','old_value',"VARCHAR(500)","VARCHAR(500) DEFAULT NULL");
CALL _i9_add_col('change_log','new_value',"VARCHAR(500) DEFAULT NULL");
CALL _i9_sync_col('change_log','new_value',"VARCHAR(500)","VARCHAR(500) DEFAULT NULL");
CALL _i9_add_col('change_log','operator_id',"BIGINT       DEFAULT NULL");
CALL _i9_sync_col('change_log','operator_id',"BIGINT","BIGINT       DEFAULT NULL");
CALL _i9_add_col('change_log','created_at',"DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('change_log','created_at',"DATETIME","DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- sys_config
CALL _i9_add_col('sys_config','cfg_key',"VARCHAR(50)  NOT NULL COMMENT '配置键'");
CALL _i9_sync_col('sys_config','cfg_key',"VARCHAR(50)","VARCHAR(50)  NOT NULL COMMENT '配置键'");
CALL _i9_add_col('sys_config','cfg_value',"VARCHAR(200) NOT NULL COMMENT '配置值'");
CALL _i9_sync_col('sys_config','cfg_value',"VARCHAR(200)","VARCHAR(200) NOT NULL COMMENT '配置值'");
CALL _i9_add_col('sys_config','remark',"VARCHAR(200) DEFAULT NULL");
CALL _i9_sync_col('sys_config','remark',"VARCHAR(200)","VARCHAR(200) DEFAULT NULL");
CALL _i9_add_col('sys_config','updated_by',"BIGINT       DEFAULT NULL");
CALL _i9_sync_col('sys_config','updated_by',"BIGINT","BIGINT       DEFAULT NULL");
CALL _i9_add_col('sys_config','updated_at',"DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('sys_config','updated_at',"DATETIME","DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- customs_doc
CALL _i9_add_col('customs_doc','title',"VARCHAR(100)  NOT NULL COMMENT '标题（一般是发票号）'");
CALL _i9_sync_col('customs_doc','title',"VARCHAR(100)","VARCHAR(100)  NOT NULL COMMENT '标题（一般是发票号）'");
CALL _i9_add_col('customs_doc','customer_id',"BIGINT        DEFAULT NULL COMMENT '客户（从订单取时带出）'");
CALL _i9_sync_col('customs_doc','customer_id',"BIGINT","BIGINT        DEFAULT NULL COMMENT '客户（从订单取时带出）'");
CALL _i9_add_col('customs_doc','packing_url',"VARCHAR(500)  DEFAULT NULL COMMENT '箱单文件'");
CALL _i9_sync_col('customs_doc','packing_url',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL COMMENT '箱单文件'");
CALL _i9_add_col('customs_doc','invoice_url',"VARCHAR(500)  DEFAULT NULL COMMENT '发票文件'");
CALL _i9_sync_col('customs_doc','invoice_url',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL COMMENT '发票文件'");
CALL _i9_add_col('customs_doc','loading_url',"VARCHAR(500)  DEFAULT NULL COMMENT '装柜计划文件'");
CALL _i9_sync_col('customs_doc','loading_url',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL COMMENT '装柜计划文件'");
CALL _i9_add_col('customs_doc','total_qty',"INT           NOT NULL DEFAULT 0 COMMENT '件数合计'");
CALL _i9_sync_col('customs_doc','total_qty',"INT","INT           NOT NULL DEFAULT 0 COMMENT '件数合计'");
CALL _i9_add_col('customs_doc','po_nos',"VARCHAR(500)  DEFAULT NULL COMMENT '涉及的 PO 号（逗号分隔）'");
CALL _i9_sync_col('customs_doc','po_nos',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL COMMENT '涉及的 PO 号（逗号分隔）'");
CALL _i9_add_col('customs_doc','snapshot',"JSON          DEFAULT NULL COMMENT '生成时的抬头/装箱参数快照'");
CALL _i9_sync_col('customs_doc','snapshot',"JSON","JSON          DEFAULT NULL COMMENT '生成时的抬头/装箱参数快照'");
CALL _i9_add_col('customs_doc','created_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('customs_doc','created_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('customs_doc','deleted',"TINYINT       NOT NULL DEFAULT 0");
CALL _i9_sync_col('customs_doc','deleted',"TINYINT","TINYINT       NOT NULL DEFAULT 0");
CALL _i9_add_col('customs_doc','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('customs_doc','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('customs_doc','company_id',"BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");
CALL _i9_sync_col('customs_doc','company_id',"BIGINT","BIGINT DEFAULT NULL COMMENT '单据归属的本司主体；空为历史待归类'");

-- customs_doc_order
CALL _i9_add_col('customs_doc_order','doc_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('customs_doc_order','doc_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('customs_doc_order','order_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('customs_doc_order','order_id',"BIGINT","BIGINT        NOT NULL");

-- company_profile
CALL _i9_add_col('company_profile','name',"VARCHAR(100) NOT NULL COMMENT '公司全称(PDF抬头/合同甲方/开票抬头)'");
CALL _i9_sync_col('company_profile','name',"VARCHAR(100)","VARCHAR(100) NOT NULL COMMENT '公司全称(PDF抬头/合同甲方/开票抬头)'");
CALL _i9_add_col('company_profile','short_name',"VARCHAR(50)  DEFAULT NULL");
CALL _i9_sync_col('company_profile','short_name',"VARCHAR(50)","VARCHAR(50)  DEFAULT NULL");
CALL _i9_add_col('company_profile','address',"VARCHAR(200) DEFAULT NULL");
CALL _i9_sync_col('company_profile','address',"VARCHAR(200)","VARCHAR(200) DEFAULT NULL");
CALL _i9_add_col('company_profile','phone',"VARCHAR(30)  DEFAULT NULL");
CALL _i9_sync_col('company_profile','phone',"VARCHAR(30)","VARCHAR(30)  DEFAULT NULL");
CALL _i9_add_col('company_profile','tax_no',"VARCHAR(30)  DEFAULT NULL COMMENT '税号'");
CALL _i9_sync_col('company_profile','tax_no',"VARCHAR(30)","VARCHAR(30)  DEFAULT NULL COMMENT '税号'");
CALL _i9_add_col('company_profile','bank_name',"VARCHAR(100) DEFAULT NULL");
CALL _i9_sync_col('company_profile','bank_name',"VARCHAR(100)","VARCHAR(100) DEFAULT NULL");
CALL _i9_add_col('company_profile','bank_account',"VARCHAR(40)  DEFAULT NULL");
CALL _i9_sync_col('company_profile','bank_account',"VARCHAR(40)","VARCHAR(40)  DEFAULT NULL");
CALL _i9_add_col('company_profile','legal_rep',"VARCHAR(50)  DEFAULT NULL COMMENT '法定代表人'");
CALL _i9_sync_col('company_profile','legal_rep',"VARCHAR(50)","VARCHAR(50)  DEFAULT NULL COMMENT '法定代表人'");
CALL _i9_add_col('company_profile','logo_url',"VARCHAR(500) DEFAULT NULL");
CALL _i9_sync_col('company_profile','logo_url',"VARCHAR(500)","VARCHAR(500) DEFAULT NULL");
CALL _i9_add_col('company_profile','seal_url',"VARCHAR(500) DEFAULT NULL COMMENT '本司电子章图片(PDF落款自动贴章,A3)'");
CALL _i9_sync_col('company_profile','seal_url',"VARCHAR(500)","VARCHAR(500) DEFAULT NULL COMMENT '本司电子章图片(PDF落款自动贴章,A3)'");
CALL _i9_add_col('company_profile','is_default',"TINYINT      NOT NULL DEFAULT 0 COMMENT '1=默认主体'");
CALL _i9_sync_col('company_profile','is_default',"TINYINT","TINYINT      NOT NULL DEFAULT 0 COMMENT '1=默认主体'");
CALL _i9_add_col('company_profile','remark',"VARCHAR(200) DEFAULT NULL");
CALL _i9_sync_col('company_profile','remark',"VARCHAR(200)","VARCHAR(200) DEFAULT NULL");
CALL _i9_add_col('company_profile','deleted',"TINYINT      NOT NULL DEFAULT 0");
CALL _i9_sync_col('company_profile','deleted',"TINYINT","TINYINT      NOT NULL DEFAULT 0");
CALL _i9_add_col('company_profile','created_at',"DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('company_profile','created_at',"DATETIME","DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('company_profile','updated_at',"DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('company_profile','updated_at',"DATETIME","DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- feedback
CALL _i9_add_col('feedback','user_id',"BIGINT       NOT NULL COMMENT '提交用户(内部用户ID 或 供应商账号ID,按 user_type 区分)'");
CALL _i9_sync_col('feedback','user_id',"BIGINT","BIGINT       NOT NULL COMMENT '提交用户(内部用户ID 或 供应商账号ID,按 user_type 区分)'");
CALL _i9_add_col('feedback','user_type',"ENUM('INTERNAL','SUPPLIER') NOT NULL DEFAULT 'INTERNAL' COMMENT '提交人来源;两套ID各自独立,不加此列会串号'");
CALL _i9_sync_col('feedback','user_type',"ENUM('INTERNAL','SUPPLIER')","ENUM('INTERNAL','SUPPLIER') NOT NULL DEFAULT 'INTERNAL' COMMENT '提交人来源;两套ID各自独立,不加此列会串号'");
CALL _i9_add_col('feedback','username',"VARCHAR(50)  DEFAULT NULL COMMENT '提交人(快照)'");
CALL _i9_sync_col('feedback','username',"VARCHAR(50)","VARCHAR(50)  DEFAULT NULL COMMENT '提交人(快照)'");
CALL _i9_add_col('feedback','content',"TEXT         NOT NULL COMMENT '问题描述'");
CALL _i9_sync_col('feedback','content',"TEXT","TEXT         NOT NULL COMMENT '问题描述'");
CALL _i9_add_col('feedback','images',"TEXT         DEFAULT NULL COMMENT '图片URL(JSON数组)'");
CALL _i9_sync_col('feedback','images',"TEXT","TEXT         DEFAULT NULL COMMENT '图片URL(JSON数组)'");
CALL _i9_add_col('feedback','page_url',"VARCHAR(255) DEFAULT NULL COMMENT '提交页面'");
CALL _i9_sync_col('feedback','page_url',"VARCHAR(255)","VARCHAR(255) DEFAULT NULL COMMENT '提交页面'");
CALL _i9_add_col('feedback','status',"ENUM('PENDING','HANDLED') NOT NULL DEFAULT 'PENDING'");
CALL _i9_sync_col('feedback','status',"ENUM('PENDING','HANDLED')","ENUM('PENDING','HANDLED') NOT NULL DEFAULT 'PENDING'");
CALL _i9_add_col('feedback','reply',"VARCHAR(500) DEFAULT NULL COMMENT '处理回复'");
CALL _i9_sync_col('feedback','reply',"VARCHAR(500)","VARCHAR(500) DEFAULT NULL COMMENT '处理回复'");
CALL _i9_add_col('feedback','reply_at',"DATETIME     DEFAULT NULL COMMENT '回复时间'");
CALL _i9_sync_col('feedback','reply_at',"DATETIME","DATETIME     DEFAULT NULL COMMENT '回复时间'");
CALL _i9_add_col('feedback','reply_read',"TINYINT      NOT NULL DEFAULT 0 COMMENT '提交人是否已读回复(0未读=右下角红点)'");
CALL _i9_sync_col('feedback','reply_read',"TINYINT","TINYINT      NOT NULL DEFAULT 0 COMMENT '提交人是否已读回复(0未读=右下角红点)'");
CALL _i9_add_col('feedback','deleted',"TINYINT      NOT NULL DEFAULT 0");
CALL _i9_sync_col('feedback','deleted',"TINYINT","TINYINT      NOT NULL DEFAULT 0");
CALL _i9_add_col('feedback','created_at',"DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('feedback','created_at',"DATETIME","DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- error_log
CALL _i9_add_col('error_log','fingerprint',"VARCHAR(40)   NOT NULL COMMENT '去重指纹'");
CALL _i9_sync_col('error_log','fingerprint',"VARCHAR(40)","VARCHAR(40)   NOT NULL COMMENT '去重指纹'");
CALL _i9_add_col('error_log','method',"VARCHAR(10)   NOT NULL");
CALL _i9_sync_col('error_log','method',"VARCHAR(10)","VARCHAR(10)   NOT NULL");
CALL _i9_add_col('error_log','path',"VARCHAR(255)  NOT NULL");
CALL _i9_sync_col('error_log','path',"VARCHAR(255)","VARCHAR(255)  NOT NULL");
CALL _i9_add_col('error_log','status_code',"INT           NOT NULL DEFAULT 500");
CALL _i9_sync_col('error_log','status_code',"INT","INT           NOT NULL DEFAULT 500");
CALL _i9_add_col('error_log','code',"INT           NOT NULL DEFAULT 5000 COMMENT '业务返回码'");
CALL _i9_sync_col('error_log','code',"INT","INT           NOT NULL DEFAULT 5000 COMMENT '业务返回码'");
CALL _i9_add_col('error_log','error_type',"VARCHAR(100)  DEFAULT NULL COMMENT '异常类型'");
CALL _i9_sync_col('error_log','error_type',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '异常类型'");
CALL _i9_add_col('error_log','message',"VARCHAR(1000) DEFAULT NULL");
CALL _i9_sync_col('error_log','message',"VARCHAR(1000)","VARCHAR(1000) DEFAULT NULL");
CALL _i9_add_col('error_log','stack',"TEXT          DEFAULT NULL COMMENT '堆栈(仅未捕获/500)'");
CALL _i9_sync_col('error_log','stack',"TEXT","TEXT          DEFAULT NULL COMMENT '堆栈(仅未捕获/500)'");
CALL _i9_add_col('error_log','req_input',"TEXT          DEFAULT NULL COMMENT '输入上下文(query/params/body脱敏)'");
CALL _i9_sync_col('error_log','req_input',"TEXT","TEXT          DEFAULT NULL COMMENT '输入上下文(query/params/body脱敏)'");
CALL _i9_add_col('error_log','resp_output',"TEXT          DEFAULT NULL COMMENT '输出(code/msg)'");
CALL _i9_sync_col('error_log','resp_output',"TEXT","TEXT          DEFAULT NULL COMMENT '输出(code/msg)'");
CALL _i9_add_col('error_log','user_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('error_log','user_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('error_log','username',"VARCHAR(50)   DEFAULT NULL");
CALL _i9_sync_col('error_log','username',"VARCHAR(50)","VARCHAR(50)   DEFAULT NULL");
CALL _i9_add_col('error_log','ip',"VARCHAR(45)   DEFAULT NULL");
CALL _i9_sync_col('error_log','ip',"VARCHAR(45)","VARCHAR(45)   DEFAULT NULL");
CALL _i9_add_col('error_log','count',"INT           NOT NULL DEFAULT 1 COMMENT '同类累计次数'");
CALL _i9_sync_col('error_log','count',"INT","INT           NOT NULL DEFAULT 1 COMMENT '同类累计次数'");
CALL _i9_add_col('error_log','status',"ENUM('OPEN','HANDLED') NOT NULL DEFAULT 'OPEN'");
CALL _i9_sync_col('error_log','status',"ENUM('OPEN','HANDLED')","ENUM('OPEN','HANDLED') NOT NULL DEFAULT 'OPEN'");
CALL _i9_add_col('error_log','first_seen',"DATETIME      NOT NULL");
CALL _i9_sync_col('error_log','first_seen',"DATETIME","DATETIME      NOT NULL");
CALL _i9_add_col('error_log','last_seen',"DATETIME      NOT NULL");
CALL _i9_sync_col('error_log','last_seen',"DATETIME","DATETIME      NOT NULL");
CALL _i9_add_col('error_log','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('error_log','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('error_log','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('error_log','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- export_tax_invoice_line
CALL _i9_add_col('export_tax_invoice_line','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('export_tax_invoice_line','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('export_tax_invoice_line','invoice_no',"VARCHAR(40)   NOT NULL COMMENT '数电发票号码(20位)或发票代码+发票号码'");
CALL _i9_sync_col('export_tax_invoice_line','invoice_no',"VARCHAR(40)","VARCHAR(40)   NOT NULL COMMENT '数电发票号码(20位)或发票代码+发票号码'");
CALL _i9_add_col('export_tax_invoice_line','line_seq',"INT           NOT NULL DEFAULT 1 COMMENT '同张发票内明细序号'");
CALL _i9_sync_col('export_tax_invoice_line','line_seq',"INT","INT           NOT NULL DEFAULT 1 COMMENT '同张发票内明细序号'");
CALL _i9_add_col('export_tax_invoice_line','seller_tax_no',"VARCHAR(30)   DEFAULT NULL COMMENT '销方识别号'");
CALL _i9_sync_col('export_tax_invoice_line','seller_tax_no',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '销方识别号'");
CALL _i9_add_col('export_tax_invoice_line','seller_name',"VARCHAR(200)  NOT NULL COMMENT '销方名称'");
CALL _i9_sync_col('export_tax_invoice_line','seller_name',"VARCHAR(200)","VARCHAR(200)  NOT NULL COMMENT '销方名称'");
CALL _i9_add_col('export_tax_invoice_line','buyer_tax_no',"VARCHAR(30)   DEFAULT NULL COMMENT '购方识别号'");
CALL _i9_sync_col('export_tax_invoice_line','buyer_tax_no',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '购方识别号'");
CALL _i9_add_col('export_tax_invoice_line','buyer_name',"VARCHAR(200)  NOT NULL COMMENT '购买方名称'");
CALL _i9_sync_col('export_tax_invoice_line','buyer_name',"VARCHAR(200)","VARCHAR(200)  NOT NULL COMMENT '购买方名称'");
CALL _i9_add_col('export_tax_invoice_line','issue_date',"DATE          NOT NULL COMMENT '开票日期'");
CALL _i9_sync_col('export_tax_invoice_line','issue_date',"DATE","DATE          NOT NULL COMMENT '开票日期'");
CALL _i9_add_col('export_tax_invoice_line','tax_category_code',"VARCHAR(30)   DEFAULT NULL COMMENT '税收分类编码'");
CALL _i9_sync_col('export_tax_invoice_line','tax_category_code',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '税收分类编码'");
CALL _i9_add_col('export_tax_invoice_line','goods_name',"VARCHAR(200)  NOT NULL COMMENT '货物或应税劳务名称原文'");
CALL _i9_sync_col('export_tax_invoice_line','goods_name',"VARCHAR(200)","VARCHAR(200)  NOT NULL COMMENT '货物或应税劳务名称原文'");
CALL _i9_add_col('export_tax_invoice_line','goods_name_norm',"VARCHAR(120)  NOT NULL COMMENT '归一化品名(去*分类*前缀)'");
CALL _i9_sync_col('export_tax_invoice_line','goods_name_norm',"VARCHAR(120)","VARCHAR(120)  NOT NULL COMMENT '归一化品名(去*分类*前缀)'");
CALL _i9_add_col('export_tax_invoice_line','unit',"VARCHAR(30)   DEFAULT NULL COMMENT '单位'");
CALL _i9_sync_col('export_tax_invoice_line','unit',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL COMMENT '单位'");
CALL _i9_add_col('export_tax_invoice_line','quantity',"DECIMAL(15,5) DEFAULT NULL COMMENT '数量'");
CALL _i9_sync_col('export_tax_invoice_line','quantity',"DECIMAL(15,5)","DECIMAL(15,5) DEFAULT NULL COMMENT '数量'");
CALL _i9_add_col('export_tax_invoice_line','unit_price',"DECIMAL(15,6) DEFAULT NULL COMMENT '单价'");
CALL _i9_sync_col('export_tax_invoice_line','unit_price',"DECIMAL(15,6)","DECIMAL(15,6) DEFAULT NULL COMMENT '单价'");
CALL _i9_add_col('export_tax_invoice_line','amount',"DECIMAL(15,2) NOT NULL COMMENT '不含税金额'");
CALL _i9_sync_col('export_tax_invoice_line','amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL COMMENT '不含税金额'");
CALL _i9_add_col('export_tax_invoice_line','tax_rate',"DECIMAL(5,2)  NOT NULL COMMENT '税率(%)'");
CALL _i9_sync_col('export_tax_invoice_line','tax_rate',"DECIMAL(5,2)","DECIMAL(5,2)  NOT NULL COMMENT '税率(%)'");
CALL _i9_add_col('export_tax_invoice_line','tax_amount',"DECIMAL(15,2) NOT NULL COMMENT '税额'");
CALL _i9_sync_col('export_tax_invoice_line','tax_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL COMMENT '税额'");
CALL _i9_add_col('export_tax_invoice_line','total_amount',"DECIMAL(15,2) NOT NULL COMMENT '价税合计'");
CALL _i9_sync_col('export_tax_invoice_line','total_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL COMMENT '价税合计'");
CALL _i9_add_col('export_tax_invoice_line','refundable_amount',"DECIMAL(15,2) NOT NULL COMMENT '测算应退税额'");
CALL _i9_sync_col('export_tax_invoice_line','refundable_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL COMMENT '测算应退税额'");
CALL _i9_add_col('export_tax_invoice_line','invoice_status',"VARCHAR(20)   NOT NULL COMMENT '正常/已红冲/作废'");
CALL _i9_sync_col('export_tax_invoice_line','invoice_status',"VARCHAR(20)","VARCHAR(20)   NOT NULL COMMENT '正常/已红冲/作废'");
CALL _i9_add_col('export_tax_invoice_line','is_positive',"TINYINT       NOT NULL DEFAULT 1 COMMENT '1=正数发票 0=负数'");
CALL _i9_sync_col('export_tax_invoice_line','is_positive',"TINYINT","TINYINT       NOT NULL DEFAULT 1 COMMENT '1=正数发票 0=负数'");
CALL _i9_add_col('export_tax_invoice_line','remark',"VARCHAR(500)  DEFAULT NULL COMMENT '发票备注原文'");
CALL _i9_sync_col('export_tax_invoice_line','remark',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL COMMENT '发票备注原文'");
CALL _i9_add_col('export_tax_invoice_line','contract_no',"VARCHAR(100)  DEFAULT NULL COMMENT '自动提取或手工挂接的出口合同号'");
CALL _i9_sync_col('export_tax_invoice_line','contract_no',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '自动提取或手工挂接的出口合同号'");
CALL _i9_add_col('export_tax_invoice_line','tax_invoice_id',"BIGINT        DEFAULT NULL COMMENT '关联财务整票台账fin_tax_invoice.id'");
CALL _i9_sync_col('export_tax_invoice_line','tax_invoice_id',"BIGINT","BIGINT        DEFAULT NULL COMMENT '关联财务整票台账fin_tax_invoice.id'");
CALL _i9_add_col('export_tax_invoice_line','match_source',"VARCHAR(20)   NOT NULL DEFAULT 'UNMATCHED' COMMENT 'AUTO_REMARK/MANUAL/MULTI/UNMATCHED'");
CALL _i9_sync_col('export_tax_invoice_line','match_source',"VARCHAR(20)","VARCHAR(20)   NOT NULL DEFAULT 'UNMATCHED' COMMENT 'AUTO_REMARK/MANUAL/MULTI/UNMATCHED'");
CALL _i9_add_col('export_tax_invoice_line','source_values',"JSON          NOT NULL COMMENT '原始行完整保留'");
CALL _i9_sync_col('export_tax_invoice_line','source_values',"JSON","JSON          NOT NULL COMMENT '原始行完整保留'");
CALL _i9_add_col('export_tax_invoice_line','source_file',"VARCHAR(255)  NOT NULL COMMENT '来源文件名'");
CALL _i9_sync_col('export_tax_invoice_line','source_file',"VARCHAR(255)","VARCHAR(255)  NOT NULL COMMENT '来源文件名'");
CALL _i9_add_col('export_tax_invoice_line','imported_by',"BIGINT        NOT NULL");
CALL _i9_sync_col('export_tax_invoice_line','imported_by',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('export_tax_invoice_line','imported_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('export_tax_invoice_line','imported_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- bank_refund_statement
CALL _i9_add_col('bank_refund_statement','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('bank_refund_statement','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('bank_refund_statement','bank_serial_no',"VARCHAR(100)  NOT NULL COMMENT '银行流水号(为空时用行SHA256前缀兜底)'");
CALL _i9_sync_col('bank_refund_statement','bank_serial_no',"VARCHAR(100)","VARCHAR(100)  NOT NULL COMMENT '银行流水号(为空时用行SHA256前缀兜底)'");
CALL _i9_add_col('bank_refund_statement','tx_time',"DATETIME      NOT NULL COMMENT '交易时间'");
CALL _i9_sync_col('bank_refund_statement','tx_time',"DATETIME","DATETIME      NOT NULL COMMENT '交易时间'");
CALL _i9_add_col('bank_refund_statement','tx_date',"DATE          NOT NULL COMMENT '交易日期'");
CALL _i9_sync_col('bank_refund_statement','tx_date',"DATE","DATE          NOT NULL COMMENT '交易日期'");
CALL _i9_add_col('bank_refund_statement','summary',"VARCHAR(100)  DEFAULT NULL COMMENT '摘要'");
CALL _i9_sync_col('bank_refund_statement','summary',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '摘要'");
CALL _i9_add_col('bank_refund_statement','credit_amount',"DECIMAL(15,2) NOT NULL COMMENT '贷方发生额(实到退税额)'");
CALL _i9_sync_col('bank_refund_statement','credit_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL COMMENT '贷方发生额(实到退税额)'");
CALL _i9_add_col('bank_refund_statement','counterparty_name',"VARCHAR(200)  DEFAULT NULL COMMENT '对方户名'");
CALL _i9_sync_col('bank_refund_statement','counterparty_name',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL COMMENT '对方户名'");
CALL _i9_add_col('bank_refund_statement','counterparty_account',"VARCHAR(100)  DEFAULT NULL COMMENT '对方账号'");
CALL _i9_sync_col('bank_refund_statement','counterparty_account',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL COMMENT '对方账号'");
CALL _i9_add_col('bank_refund_statement','counterparty_bank',"VARCHAR(200)  DEFAULT NULL COMMENT '对方银行'");
CALL _i9_sync_col('bank_refund_statement','counterparty_bank',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL COMMENT '对方银行'");
CALL _i9_add_col('bank_refund_statement','remark',"VARCHAR(500)  DEFAULT NULL COMMENT '备注信息(含电子退库/纳税人信息)'");
CALL _i9_sync_col('bank_refund_statement','remark',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL COMMENT '备注信息(含电子退库/纳税人信息)'");
CALL _i9_add_col('bank_refund_statement','fin_statement_id',"BIGINT        DEFAULT NULL COMMENT '关联通用多户银行流水fin_bank_statement.id'");
CALL _i9_sync_col('bank_refund_statement','fin_statement_id',"BIGINT","BIGINT        DEFAULT NULL COMMENT '关联通用多户银行流水fin_bank_statement.id'");
CALL _i9_add_col('bank_refund_statement','allocated_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00 COMMENT '已核销分配金额'");
CALL _i9_sync_col('bank_refund_statement','allocated_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00 COMMENT '已核销分配金额'");
CALL _i9_add_col('bank_refund_statement','match_status',"VARCHAR(20)   NOT NULL DEFAULT 'UNMATCHED' COMMENT 'UNMATCHED/PARTIAL/MATCHED'");
CALL _i9_sync_col('bank_refund_statement','match_status',"VARCHAR(20)","VARCHAR(20)   NOT NULL DEFAULT 'UNMATCHED' COMMENT 'UNMATCHED/PARTIAL/MATCHED'");
CALL _i9_add_col('bank_refund_statement','source_values',"JSON          NOT NULL COMMENT '原始行完整保留'");
CALL _i9_sync_col('bank_refund_statement','source_values',"JSON","JSON          NOT NULL COMMENT '原始行完整保留'");
CALL _i9_add_col('bank_refund_statement','source_file',"VARCHAR(255)  NOT NULL COMMENT '来源文件名'");
CALL _i9_sync_col('bank_refund_statement','source_file',"VARCHAR(255)","VARCHAR(255)  NOT NULL COMMENT '来源文件名'");
CALL _i9_add_col('bank_refund_statement','imported_by',"BIGINT        NOT NULL");
CALL _i9_sync_col('bank_refund_statement','imported_by',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('bank_refund_statement','imported_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('bank_refund_statement','imported_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- export_tax_refund_match
CALL _i9_add_col('export_tax_refund_match','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('export_tax_refund_match','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('export_tax_refund_match','contract_no',"VARCHAR(100)  NOT NULL COMMENT '出口合同号'");
CALL _i9_sync_col('export_tax_refund_match','contract_no',"VARCHAR(100)","VARCHAR(100)  NOT NULL COMMENT '出口合同号'");
CALL _i9_add_col('export_tax_refund_match','bank_statement_id',"BIGINT        NOT NULL COMMENT '关联银行退库流水ID'");
CALL _i9_sync_col('export_tax_refund_match','bank_statement_id',"BIGINT","BIGINT        NOT NULL COMMENT '关联银行退库流水ID'");
CALL _i9_add_col('export_tax_refund_match','matched_amount',"DECIMAL(15,2) NOT NULL COMMENT '本票分配的退库到账金额'");
CALL _i9_sync_col('export_tax_refund_match','matched_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL COMMENT '本票分配的退库到账金额'");
CALL _i9_add_col('export_tax_refund_match','invoice_tax_total',"DECIMAL(15,2) NOT NULL COMMENT '核销时本票进项应退税额快照'");
CALL _i9_sync_col('export_tax_refund_match','invoice_tax_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL COMMENT '核销时本票进项应退税额快照'");
CALL _i9_add_col('export_tax_refund_match','diff_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00 COMMENT '实到与应退差额(matched-invoice)'");
CALL _i9_sync_col('export_tax_refund_match','diff_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00 COMMENT '实到与应退差额(matched-invoice)'");
CALL _i9_add_col('export_tax_refund_match','settlement_synced',"TINYINT       NOT NULL DEFAULT 0 COMMENT '1=已回写结算单 0=待回写'");
CALL _i9_sync_col('export_tax_refund_match','settlement_synced',"TINYINT","TINYINT       NOT NULL DEFAULT 0 COMMENT '1=已回写结算单 0=待回写'");
CALL _i9_add_col('export_tax_refund_match','sync_detail',"JSON          DEFAULT NULL COMMENT '回写明细[{settlement_id,settlement_no,order_id,amount,request_key}]'");
CALL _i9_sync_col('export_tax_refund_match','sync_detail',"JSON","JSON          DEFAULT NULL COMMENT '回写明细[{settlement_id,settlement_no,order_id,amount,request_key}]'");
CALL _i9_add_col('export_tax_refund_match','remark',"VARCHAR(300)  DEFAULT NULL");
CALL _i9_sync_col('export_tax_refund_match','remark',"VARCHAR(300)","VARCHAR(300)  DEFAULT NULL");
CALL _i9_add_col('export_tax_refund_match','created_by',"BIGINT        NOT NULL");
CALL _i9_sync_col('export_tax_refund_match','created_by',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('export_tax_refund_match','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('export_tax_refund_match','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- fin_account
CALL _i9_add_col('fin_account','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_account','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_account','code',"VARCHAR(20)   NOT NULL COMMENT '达泰现行4-2-2-2纯数字编码'");
CALL _i9_sync_col('fin_account','code',"VARCHAR(20)","VARCHAR(20)   NOT NULL COMMENT '达泰现行4-2-2-2纯数字编码'");
CALL _i9_add_col('fin_account','name',"VARCHAR(80)   NOT NULL COMMENT '科目名称'");
CALL _i9_sync_col('fin_account','name',"VARCHAR(80)","VARCHAR(80)   NOT NULL COMMENT '科目名称'");
CALL _i9_add_col('fin_account','parent_code',"VARCHAR(20)   DEFAULT NULL COMMENT '上级科目编码'");
CALL _i9_sync_col('fin_account','parent_code',"VARCHAR(20)","VARCHAR(20)   DEFAULT NULL COMMENT '上级科目编码'");
CALL _i9_add_col('fin_account','category',"ENUM('ASSET','LIABILITY','EQUITY','PL') NOT NULL COMMENT '科目类别'");
CALL _i9_sync_col('fin_account','category',"ENUM('ASSET','LIABILITY','EQUITY','PL')","ENUM('ASSET','LIABILITY','EQUITY','PL') NOT NULL COMMENT '科目类别'");
CALL _i9_add_col('fin_account','normal_dir',"ENUM('DEBIT','CREDIT') NOT NULL COMMENT '余额方向'");
CALL _i9_sync_col('fin_account','normal_dir',"ENUM('DEBIT','CREDIT')","ENUM('DEBIT','CREDIT') NOT NULL COMMENT '余额方向'");
CALL _i9_add_col('fin_account','is_leaf',"TINYINT       NOT NULL DEFAULT 1 COMMENT '1=末级可记账 0=上级'");
CALL _i9_sync_col('fin_account','is_leaf',"TINYINT","TINYINT       NOT NULL DEFAULT 1 COMMENT '1=末级可记账 0=上级'");
CALL _i9_add_col('fin_account','aux_type',"ENUM('NONE','BANK','CUSTOMER','SUPPLIER','EMPLOYEE') NOT NULL DEFAULT 'NONE'");
CALL _i9_sync_col('fin_account','aux_type',"ENUM('NONE','BANK','CUSTOMER','SUPPLIER','EMPLOYEE')","ENUM('NONE','BANK','CUSTOMER','SUPPLIER','EMPLOYEE') NOT NULL DEFAULT 'NONE'");
CALL _i9_add_col('fin_account','currency_mode',"VARCHAR(10)   NOT NULL DEFAULT 'CNY' COMMENT 'CNY或外币代码如USD'");
CALL _i9_sync_col('fin_account','currency_mode',"VARCHAR(10)","VARCHAR(10)   NOT NULL DEFAULT 'CNY' COMMENT 'CNY或外币代码如USD'");
CALL _i9_add_col('fin_account','is_preset',"TINYINT       NOT NULL DEFAULT 1 COMMENT '1=系统预置 0=用户扩展'");
CALL _i9_sync_col('fin_account','is_preset',"TINYINT","TINYINT       NOT NULL DEFAULT 1 COMMENT '1=系统预置 0=用户扩展'");
CALL _i9_add_col('fin_account','enabled',"TINYINT       NOT NULL DEFAULT 1");
CALL _i9_sync_col('fin_account','enabled',"TINYINT","TINYINT       NOT NULL DEFAULT 1");
CALL _i9_add_col('fin_account','remark',"VARCHAR(200)  DEFAULT NULL");
CALL _i9_sync_col('fin_account','remark',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL");
CALL _i9_add_col('fin_account','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_account','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('fin_account','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_account','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- fin_period
CALL _i9_add_col('fin_period','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_period','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_period','period',"CHAR(7)       NOT NULL COMMENT 'YYYY-MM'");
CALL _i9_sync_col('fin_period','period',"CHAR(7)","CHAR(7)       NOT NULL COMMENT 'YYYY-MM'");
CALL _i9_add_col('fin_period','status',"ENUM('OPEN','CLOSED','REOPENED') NOT NULL DEFAULT 'OPEN'");
CALL _i9_sync_col('fin_period','status',"ENUM('OPEN','CLOSED','REOPENED')","ENUM('OPEN','CLOSED','REOPENED') NOT NULL DEFAULT 'OPEN'");
CALL _i9_add_col('fin_period','closed_at',"DATETIME      DEFAULT NULL");
CALL _i9_sync_col('fin_period','closed_at',"DATETIME","DATETIME      DEFAULT NULL");
CALL _i9_add_col('fin_period','closed_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_period','closed_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_period','reopen_reason',"VARCHAR(200)  DEFAULT NULL");
CALL _i9_sync_col('fin_period','reopen_reason',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL");
CALL _i9_add_col('fin_period','reopened_at',"DATETIME      DEFAULT NULL");
CALL _i9_sync_col('fin_period','reopened_at',"DATETIME","DATETIME      DEFAULT NULL");
CALL _i9_add_col('fin_period','reopened_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_period','reopened_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_period','transfer_voucher_ids',"JSON          DEFAULT NULL COMMENT '结转凭证ID数组'");
CALL _i9_sync_col('fin_period','transfer_voucher_ids',"JSON","JSON          DEFAULT NULL COMMENT '结转凭证ID数组'");
CALL _i9_add_col('fin_period','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_period','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('fin_period','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_period','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- fin_bank_account
CALL _i9_add_col('fin_bank_account','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_bank_account','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_bank_account','account_code',"VARCHAR(20)   NOT NULL COMMENT '1002下8位末级编码'");
CALL _i9_sync_col('fin_bank_account','account_code',"VARCHAR(20)","VARCHAR(20)   NOT NULL COMMENT '1002下8位末级编码'");
CALL _i9_add_col('fin_bank_account','bank_name',"VARCHAR(100)  NOT NULL COMMENT '开户行及账户简称'");
CALL _i9_sync_col('fin_bank_account','bank_name',"VARCHAR(100)","VARCHAR(100)  NOT NULL COMMENT '开户行及账户简称'");
CALL _i9_add_col('fin_bank_account','account_no_masked',"VARCHAR(64)   DEFAULT NULL COMMENT '脱敏银行账号'");
CALL _i9_sync_col('fin_bank_account','account_no_masked',"VARCHAR(64)","VARCHAR(64)   DEFAULT NULL COMMENT '脱敏银行账号'");
CALL _i9_add_col('fin_bank_account','account_no_hash',"CHAR(64)      DEFAULT NULL COMMENT '完整账号SHA256用于自动匹配流水'");
CALL _i9_sync_col('fin_bank_account','account_no_hash',"CHAR(64)","CHAR(64)      DEFAULT NULL COMMENT '完整账号SHA256用于自动匹配流水'");
CALL _i9_add_col('fin_bank_account','currency',"CHAR(3)       NOT NULL DEFAULT 'CNY'");
CALL _i9_sync_col('fin_bank_account','currency',"CHAR(3)","CHAR(3)       NOT NULL DEFAULT 'CNY'");
CALL _i9_add_col('fin_bank_account','parser_format',"ENUM('NJCB','CMBC','NBCB','GENERIC') NOT NULL DEFAULT 'GENERIC'");
CALL _i9_sync_col('fin_bank_account','parser_format',"ENUM('NJCB','CMBC','NBCB','GENERIC')","ENUM('NJCB','CMBC','NBCB','GENERIC') NOT NULL DEFAULT 'GENERIC'");
CALL _i9_add_col('fin_bank_account','purpose',"VARCHAR(120)  DEFAULT NULL COMMENT '主要用途说明'");
CALL _i9_sync_col('fin_bank_account','purpose',"VARCHAR(120)","VARCHAR(120)  DEFAULT NULL COMMENT '主要用途说明'");
CALL _i9_add_col('fin_bank_account','is_preset',"TINYINT       NOT NULL DEFAULT 0");
CALL _i9_sync_col('fin_bank_account','is_preset',"TINYINT","TINYINT       NOT NULL DEFAULT 0");
CALL _i9_add_col('fin_bank_account','enabled',"TINYINT       NOT NULL DEFAULT 1");
CALL _i9_sync_col('fin_bank_account','enabled',"TINYINT","TINYINT       NOT NULL DEFAULT 1");
CALL _i9_add_col('fin_bank_account','created_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_bank_account','created_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_bank_account','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_bank_account','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('fin_bank_account','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_bank_account','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- fin_opening_balance
CALL _i9_add_col('fin_opening_balance','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_opening_balance','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_opening_balance','period',"CHAR(7)       NOT NULL COMMENT '建账启用期间YYYY-MM'");
CALL _i9_sync_col('fin_opening_balance','period',"CHAR(7)","CHAR(7)       NOT NULL COMMENT '建账启用期间YYYY-MM'");
CALL _i9_add_col('fin_opening_balance','account_code',"VARCHAR(20)   NOT NULL");
CALL _i9_sync_col('fin_opening_balance','account_code',"VARCHAR(20)","VARCHAR(20)   NOT NULL");
CALL _i9_add_col('fin_opening_balance','bank_account_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_opening_balance','bank_account_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_opening_balance','counterparty_type',"VARCHAR(16)   NOT NULL DEFAULT 'NONE'");
CALL _i9_sync_col('fin_opening_balance','counterparty_type',"VARCHAR(16)","VARCHAR(16)   NOT NULL DEFAULT 'NONE'");
CALL _i9_add_col('fin_opening_balance','counterparty_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_opening_balance','counterparty_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_opening_balance','counterparty_name',"VARCHAR(120)  DEFAULT NULL");
CALL _i9_sync_col('fin_opening_balance','counterparty_name',"VARCHAR(120)","VARCHAR(120)  DEFAULT NULL");
CALL _i9_add_col('fin_opening_balance','currency',"CHAR(3)       NOT NULL DEFAULT 'CNY'");
CALL _i9_sync_col('fin_opening_balance','currency',"CHAR(3)","CHAR(3)       NOT NULL DEFAULT 'CNY'");
CALL _i9_add_col('fin_opening_balance','orig_debit',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_opening_balance','orig_debit',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_opening_balance','orig_credit',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_opening_balance','orig_credit',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_opening_balance','open_rate',"DECIMAL(15,6) DEFAULT NULL COMMENT '期初外币折算汇率'");
CALL _i9_sync_col('fin_opening_balance','open_rate',"DECIMAL(15,6)","DECIMAL(15,6) DEFAULT NULL COMMENT '期初外币折算汇率'");
CALL _i9_add_col('fin_opening_balance','debit',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_opening_balance','debit',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_opening_balance','credit',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_opening_balance','credit',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_opening_balance','locked',"TINYINT       NOT NULL DEFAULT 0");
CALL _i9_sync_col('fin_opening_balance','locked',"TINYINT","TINYINT       NOT NULL DEFAULT 0");
CALL _i9_add_col('fin_opening_balance','updated_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_opening_balance','updated_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_opening_balance','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_opening_balance','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- fin_bank_statement
CALL _i9_add_col('fin_bank_statement','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_bank_statement','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_bank_statement','bank_account_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_bank_statement','bank_account_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_bank_statement','tx_date',"DATE          NOT NULL");
CALL _i9_sync_col('fin_bank_statement','tx_date',"DATE","DATE          NOT NULL");
CALL _i9_add_col('fin_bank_statement','tx_time',"DATETIME      DEFAULT NULL");
CALL _i9_sync_col('fin_bank_statement','tx_time',"DATETIME","DATETIME      DEFAULT NULL");
CALL _i9_add_col('fin_bank_statement','serial_no',"VARCHAR(100)  NOT NULL");
CALL _i9_sync_col('fin_bank_statement','serial_no',"VARCHAR(100)","VARCHAR(100)  NOT NULL");
CALL _i9_add_col('fin_bank_statement','direction',"ENUM('IN','OUT') NOT NULL");
CALL _i9_sync_col('fin_bank_statement','direction',"ENUM('IN','OUT')","ENUM('IN','OUT') NOT NULL");
CALL _i9_add_col('fin_bank_statement','amount',"DECIMAL(15,2) NOT NULL");
CALL _i9_sync_col('fin_bank_statement','amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL");
CALL _i9_add_col('fin_bank_statement','currency',"CHAR(3)       NOT NULL DEFAULT 'CNY'");
CALL _i9_sync_col('fin_bank_statement','currency',"CHAR(3)","CHAR(3)       NOT NULL DEFAULT 'CNY'");
CALL _i9_add_col('fin_bank_statement','balance_after',"DECIMAL(15,2) DEFAULT NULL");
CALL _i9_sync_col('fin_bank_statement','balance_after',"DECIMAL(15,2)","DECIMAL(15,2) DEFAULT NULL");
CALL _i9_add_col('fin_bank_statement','counterparty_name',"VARCHAR(160)  DEFAULT NULL");
CALL _i9_sync_col('fin_bank_statement','counterparty_name',"VARCHAR(160)","VARCHAR(160)  DEFAULT NULL");
CALL _i9_add_col('fin_bank_statement','counterparty_account',"VARCHAR(80)   DEFAULT NULL");
CALL _i9_sync_col('fin_bank_statement','counterparty_account',"VARCHAR(80)","VARCHAR(80)   DEFAULT NULL");
CALL _i9_add_col('fin_bank_statement','summary',"VARCHAR(255)  DEFAULT NULL");
CALL _i9_sync_col('fin_bank_statement','summary',"VARCHAR(255)","VARCHAR(255)  DEFAULT NULL");
CALL _i9_add_col('fin_bank_statement','biz_kind',"VARCHAR(30)   DEFAULT NULL");
CALL _i9_sync_col('fin_bank_statement','biz_kind',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL");
CALL _i9_add_col('fin_bank_statement','fx_pair_key',"VARCHAR(100)  DEFAULT NULL");
CALL _i9_sync_col('fin_bank_statement','fx_pair_key',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL");
CALL _i9_add_col('fin_bank_statement','fx_rate',"DECIMAL(15,6) DEFAULT NULL");
CALL _i9_sync_col('fin_bank_statement','fx_rate',"DECIMAL(15,6)","DECIMAL(15,6) DEFAULT NULL");
CALL _i9_add_col('fin_bank_statement','fx_rate_source',"ENUM('SETTLEMENT','MANUAL','NONE') NOT NULL DEFAULT 'NONE'");
CALL _i9_sync_col('fin_bank_statement','fx_rate_source',"ENUM('SETTLEMENT','MANUAL','NONE')","ENUM('SETTLEMENT','MANUAL','NONE') NOT NULL DEFAULT 'NONE'");
CALL _i9_add_col('fin_bank_statement','dispatch_status',"ENUM('UNPUSHED','PUSHED','RETURNED','DONE') NOT NULL DEFAULT 'UNPUSHED'");
CALL _i9_sync_col('fin_bank_statement','dispatch_status',"ENUM('UNPUSHED','PUSHED','RETURNED','DONE')","ENUM('UNPUSHED','PUSHED','RETURNED','DONE') NOT NULL DEFAULT 'UNPUSHED'");
CALL _i9_add_col('fin_bank_statement','match_status',"ENUM('UNMATCHED','PARTIAL','MATCHED') NOT NULL DEFAULT 'UNMATCHED'");
CALL _i9_sync_col('fin_bank_statement','match_status',"ENUM('UNMATCHED','PARTIAL','MATCHED')","ENUM('UNMATCHED','PARTIAL','MATCHED') NOT NULL DEFAULT 'UNMATCHED'");
CALL _i9_add_col('fin_bank_statement','voucher_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_bank_statement','voucher_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_bank_statement','source_file',"VARCHAR(255)  DEFAULT NULL");
CALL _i9_sync_col('fin_bank_statement','source_file',"VARCHAR(255)","VARCHAR(255)  DEFAULT NULL");
CALL _i9_add_col('fin_bank_statement','imported_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_bank_statement','imported_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_bank_statement','imported_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_bank_statement','imported_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- fin_bank_dispatch_log
CALL _i9_add_col('fin_bank_dispatch_log','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_bank_dispatch_log','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_bank_dispatch_log','statement_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_bank_dispatch_log','statement_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_bank_dispatch_log','action',"ENUM('PUSH','RETURN','MATCH','UNMATCH') NOT NULL");
CALL _i9_sync_col('fin_bank_dispatch_log','action',"ENUM('PUSH','RETURN','MATCH','UNMATCH')","ENUM('PUSH','RETURN','MATCH','UNMATCH') NOT NULL");
CALL _i9_add_col('fin_bank_dispatch_log','operator_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_bank_dispatch_log','operator_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_bank_dispatch_log','target_user_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_bank_dispatch_log','target_user_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_bank_dispatch_log','remark',"VARCHAR(300)  DEFAULT NULL");
CALL _i9_sync_col('fin_bank_dispatch_log','remark',"VARCHAR(300)","VARCHAR(300)  DEFAULT NULL");
CALL _i9_add_col('fin_bank_dispatch_log','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_bank_dispatch_log','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- fin_tax_invoice
CALL _i9_add_col('fin_tax_invoice','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_tax_invoice','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_tax_invoice','invoice_no',"VARCHAR(40)   NOT NULL");
CALL _i9_sync_col('fin_tax_invoice','invoice_no',"VARCHAR(40)","VARCHAR(40)   NOT NULL");
CALL _i9_add_col('fin_tax_invoice','invoice_code',"VARCHAR(30)   DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','invoice_code',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','paper_no',"VARCHAR(30)   DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','paper_no',"VARCHAR(30)","VARCHAR(30)   DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','is_digital',"TINYINT       NOT NULL DEFAULT 1");
CALL _i9_sync_col('fin_tax_invoice','is_digital',"TINYINT","TINYINT       NOT NULL DEFAULT 1");
CALL _i9_add_col('fin_tax_invoice','issue_date',"DATE          NOT NULL");
CALL _i9_sync_col('fin_tax_invoice','issue_date',"DATE","DATE          NOT NULL");
CALL _i9_add_col('fin_tax_invoice','seller_name',"VARCHAR(160)  DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','seller_name',"VARCHAR(160)","VARCHAR(160)  DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','seller_tax_no',"VARCHAR(40)   DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','seller_tax_no',"VARCHAR(40)","VARCHAR(40)   DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','buyer_name',"VARCHAR(160)  DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','buyer_name',"VARCHAR(160)","VARCHAR(160)  DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','buyer_tax_no',"VARCHAR(40)   DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','buyer_tax_no',"VARCHAR(40)","VARCHAR(40)   DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_tax_invoice','amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_tax_invoice','tax_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_tax_invoice','tax_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_tax_invoice','effective_tax_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_tax_invoice','effective_tax_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_tax_invoice','total_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_tax_invoice','total_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_tax_invoice','invoice_type',"VARCHAR(60)   DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','invoice_type',"VARCHAR(60)","VARCHAR(60)   DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','biz_type',"VARCHAR(40)   DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','biz_type',"VARCHAR(40)","VARCHAR(40)   DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','invoice_status',"VARCHAR(20)   NOT NULL DEFAULT '正常'");
CALL _i9_sync_col('fin_tax_invoice','invoice_status',"VARCHAR(20)","VARCHAR(20)   NOT NULL DEFAULT '正常'");
CALL _i9_add_col('fin_tax_invoice','risk_level',"VARCHAR(20)   DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','risk_level',"VARCHAR(20)","VARCHAR(20)   DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','risk_status',"VARCHAR(20)   DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','risk_status',"VARCHAR(20)","VARCHAR(20)   DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','red_lock_flag',"VARCHAR(20)   DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','red_lock_flag',"VARCHAR(20)","VARCHAR(20)   DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','contract_no',"VARCHAR(100)  DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','contract_no',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','main_contract_no',"VARCHAR(100)  DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','main_contract_no',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','usage_type',"ENUM('UNKNOWN','DEDUCT','REFUND','UNCHECKED','ABNORMAL') NOT NULL DEFAULT 'UNKNOWN'");
CALL _i9_sync_col('fin_tax_invoice','usage_type',"ENUM('UNKNOWN','DEDUCT','REFUND','UNCHECKED','ABNORMAL')","ENUM('UNKNOWN','DEDUCT','REFUND','UNCHECKED','ABNORMAL') NOT NULL DEFAULT 'UNKNOWN'");
CALL _i9_add_col('fin_tax_invoice','deduct_rule_class',"TINYINT       NOT NULL DEFAULT 0 COMMENT '1报销月 2一年银行流水 3系统供应商 0留待后期'");
CALL _i9_sync_col('fin_tax_invoice','deduct_rule_class',"TINYINT","TINYINT       NOT NULL DEFAULT 0 COMMENT '1报销月 2一年银行流水 3系统供应商 0留待后期'");
CALL _i9_add_col('fin_tax_invoice','deduct_tick_flag',"TINYINT       NOT NULL DEFAULT 0");
CALL _i9_sync_col('fin_tax_invoice','deduct_tick_flag',"TINYINT","TINYINT       NOT NULL DEFAULT 0");
CALL _i9_add_col('fin_tax_invoice','deduct_confirmed_period',"CHAR(7)       DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','deduct_confirmed_period',"CHAR(7)","CHAR(7)       DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','refund_confirmed_period',"CHAR(7)       DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','refund_confirmed_period',"CHAR(7)","CHAR(7)       DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','import_source_flags',"JSON          DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','import_source_flags',"JSON","JSON          DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','portal_reconcile_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','portal_reconcile_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','reimb_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','reimb_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','last_batch_no',"VARCHAR(60)   DEFAULT NULL");
CALL _i9_sync_col('fin_tax_invoice','last_batch_no',"VARCHAR(60)","VARCHAR(60)   DEFAULT NULL");
CALL _i9_add_col('fin_tax_invoice','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_tax_invoice','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- fin_invoice_original
CALL _i9_add_col('fin_invoice_original','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_invoice_original','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_invoice_original','invoice_no',"VARCHAR(40)   DEFAULT NULL");
CALL _i9_sync_col('fin_invoice_original','invoice_no',"VARCHAR(40)","VARCHAR(40)   DEFAULT NULL");
CALL _i9_add_col('fin_invoice_original','is_digital',"TINYINT       NOT NULL DEFAULT 1");
CALL _i9_sync_col('fin_invoice_original','is_digital',"TINYINT","TINYINT       NOT NULL DEFAULT 1");
CALL _i9_add_col('fin_invoice_original','source_type',"ENUM('FIN_BATCH','PORTAL_REUSE','EMPLOYEE_UPLOAD') NOT NULL");
CALL _i9_sync_col('fin_invoice_original','source_type',"ENUM('FIN_BATCH','PORTAL_REUSE','EMPLOYEE_UPLOAD')","ENUM('FIN_BATCH','PORTAL_REUSE','EMPLOYEE_UPLOAD') NOT NULL");
CALL _i9_add_col('fin_invoice_original','source_ref_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_invoice_original','source_ref_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_invoice_original','file_url',"VARCHAR(500)  NOT NULL");
CALL _i9_sync_col('fin_invoice_original','file_url',"VARCHAR(500)","VARCHAR(500)  NOT NULL");
CALL _i9_add_col('fin_invoice_original','original_name',"VARCHAR(255)  DEFAULT NULL");
CALL _i9_sync_col('fin_invoice_original','original_name',"VARCHAR(255)","VARCHAR(255)  DEFAULT NULL");
CALL _i9_add_col('fin_invoice_original','file_hash',"CHAR(64)      NOT NULL");
CALL _i9_sync_col('fin_invoice_original','file_hash',"CHAR(64)","CHAR(64)      NOT NULL");
CALL _i9_add_col('fin_invoice_original','uploaded_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_invoice_original','uploaded_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_invoice_original','uploaded_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_invoice_original','uploaded_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- fin_vat_tick_batch
CALL _i9_add_col('fin_vat_tick_batch','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_vat_tick_batch','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_vat_tick_batch','period',"CHAR(7)       NOT NULL");
CALL _i9_sync_col('fin_vat_tick_batch','period',"CHAR(7)","CHAR(7)       NOT NULL");
CALL _i9_add_col('fin_vat_tick_batch','batch_no',"VARCHAR(40)   NOT NULL");
CALL _i9_sync_col('fin_vat_tick_batch','batch_no',"VARCHAR(40)","VARCHAR(40)   NOT NULL");
CALL _i9_add_col('fin_vat_tick_batch','direction',"ENUM('EXPORT_TICK','IMPORT_CONFIRM') NOT NULL");
CALL _i9_sync_col('fin_vat_tick_batch','direction',"ENUM('EXPORT_TICK','IMPORT_CONFIRM')","ENUM('EXPORT_TICK','IMPORT_CONFIRM') NOT NULL");
CALL _i9_add_col('fin_vat_tick_batch','total_count',"INT           NOT NULL DEFAULT 0");
CALL _i9_sync_col('fin_vat_tick_batch','total_count',"INT","INT           NOT NULL DEFAULT 0");
CALL _i9_add_col('fin_vat_tick_batch','tick_yes_count',"INT           NOT NULL DEFAULT 0");
CALL _i9_sync_col('fin_vat_tick_batch','tick_yes_count',"INT","INT           NOT NULL DEFAULT 0");
CALL _i9_add_col('fin_vat_tick_batch','tick_yes_tax',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_vat_tick_batch','tick_yes_tax',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_vat_tick_batch','file_url',"VARCHAR(500)  DEFAULT NULL");
CALL _i9_sync_col('fin_vat_tick_batch','file_url',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL");
CALL _i9_add_col('fin_vat_tick_batch','payload_snapshot',"JSON          DEFAULT NULL");
CALL _i9_sync_col('fin_vat_tick_batch','payload_snapshot',"JSON","JSON          DEFAULT NULL");
CALL _i9_add_col('fin_vat_tick_batch','created_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_vat_tick_batch','created_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_vat_tick_batch','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_vat_tick_batch','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- fin_refund_filing_batch
CALL _i9_add_col('fin_refund_filing_batch','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_refund_filing_batch','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_refund_filing_batch','filing_period',"CHAR(6)       NOT NULL COMMENT 'YYYYMM'");
CALL _i9_sync_col('fin_refund_filing_batch','filing_period',"CHAR(6)","CHAR(6)       NOT NULL COMMENT 'YYYYMM'");
CALL _i9_add_col('fin_refund_filing_batch','batch_no',"VARCHAR(20)   NOT NULL");
CALL _i9_sync_col('fin_refund_filing_batch','batch_no',"VARCHAR(20)","VARCHAR(20)   NOT NULL");
CALL _i9_add_col('fin_refund_filing_batch','line_count',"INT           NOT NULL DEFAULT 0");
CALL _i9_sync_col('fin_refund_filing_batch','line_count',"INT","INT           NOT NULL DEFAULT 0");
CALL _i9_add_col('fin_refund_filing_batch','refundable_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_refund_filing_batch','refundable_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_refund_filing_batch','diff_cost_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_refund_filing_batch','diff_cost_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_refund_filing_batch','status',"ENUM('IMPORTED','PARTIAL','MATCHED') NOT NULL DEFAULT 'IMPORTED'");
CALL _i9_sync_col('fin_refund_filing_batch','status',"ENUM('IMPORTED','PARTIAL','MATCHED')","ENUM('IMPORTED','PARTIAL','MATCHED') NOT NULL DEFAULT 'IMPORTED'");
CALL _i9_add_col('fin_refund_filing_batch','matched_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_refund_filing_batch','matched_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_refund_filing_batch','cash_voucher_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_refund_filing_batch','cash_voucher_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_refund_filing_batch','source_file',"VARCHAR(255)  DEFAULT NULL");
CALL _i9_sync_col('fin_refund_filing_batch','source_file',"VARCHAR(255)","VARCHAR(255)  DEFAULT NULL");
CALL _i9_add_col('fin_refund_filing_batch','imported_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_refund_filing_batch','imported_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_refund_filing_batch','imported_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_refund_filing_batch','imported_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- fin_refund_filing_line
CALL _i9_add_col('fin_refund_filing_line','batch_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_refund_filing_line','batch_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_refund_filing_line','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_refund_filing_line','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_refund_filing_line','link_no',"VARCHAR(40)   NOT NULL");
CALL _i9_sync_col('fin_refund_filing_line','link_no',"VARCHAR(40)","VARCHAR(40)   NOT NULL");
CALL _i9_add_col('fin_refund_filing_line','invoice_no',"VARCHAR(40)   NOT NULL");
CALL _i9_sync_col('fin_refund_filing_line','invoice_no',"VARCHAR(40)","VARCHAR(40)   NOT NULL");
CALL _i9_add_col('fin_refund_filing_line','contract_no',"VARCHAR(100)  DEFAULT NULL");
CALL _i9_sync_col('fin_refund_filing_line','contract_no',"VARCHAR(100)","VARCHAR(100)  DEFAULT NULL");
CALL _i9_add_col('fin_refund_filing_line','declaration_no',"VARCHAR(21)   DEFAULT NULL");
CALL _i9_sync_col('fin_refund_filing_line','declaration_no',"VARCHAR(21)","VARCHAR(21)   DEFAULT NULL");
CALL _i9_add_col('fin_refund_filing_line','export_fob_rmb',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_refund_filing_line','export_fob_rmb',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_refund_filing_line','decl_tax_base',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_refund_filing_line','decl_tax_base',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_refund_filing_line','refundable_tax',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_refund_filing_line','refundable_tax',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_refund_filing_line','acq_total_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_refund_filing_line','acq_total_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_refund_filing_line','acq_tax_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_refund_filing_line','acq_tax_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_refund_filing_line','cost_diff',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_refund_filing_line','cost_diff',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_refund_filing_line','diff_status',"VARCHAR(20)   NOT NULL DEFAULT 'OK'");
CALL _i9_sync_col('fin_refund_filing_line','diff_status',"VARCHAR(20)","VARCHAR(20)   NOT NULL DEFAULT 'OK'");

-- fin_payroll_fixed
CALL _i9_add_col('fin_payroll_fixed','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_payroll_fixed','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_payroll_fixed','emp_no',"VARCHAR(30)   NOT NULL");
CALL _i9_sync_col('fin_payroll_fixed','emp_no',"VARCHAR(30)","VARCHAR(30)   NOT NULL");
CALL _i9_add_col('fin_payroll_fixed','emp_name',"VARCHAR(60)   NOT NULL");
CALL _i9_sync_col('fin_payroll_fixed','emp_name',"VARCHAR(60)","VARCHAR(60)   NOT NULL");
CALL _i9_add_col('fin_payroll_fixed','id_card_hash',"CHAR(64)      DEFAULT NULL");
CALL _i9_sync_col('fin_payroll_fixed','id_card_hash',"CHAR(64)","CHAR(64)      DEFAULT NULL");
CALL _i9_add_col('fin_payroll_fixed','department',"VARCHAR(60)   DEFAULT NULL");
CALL _i9_sync_col('fin_payroll_fixed','department',"VARCHAR(60)","VARCHAR(60)   DEFAULT NULL");
CALL _i9_add_col('fin_payroll_fixed','base_salary',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_fixed','base_salary',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_fixed','fixed_allowance',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_fixed','fixed_allowance',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_fixed','est_net_salary',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_fixed','est_net_salary',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_fixed','enabled',"TINYINT       NOT NULL DEFAULT 1");
CALL _i9_sync_col('fin_payroll_fixed','enabled',"TINYINT","TINYINT       NOT NULL DEFAULT 1");
CALL _i9_add_col('fin_payroll_fixed','updated_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_payroll_fixed','updated_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_payroll_fixed','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_payroll_fixed','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- fin_payroll_run
CALL _i9_add_col('fin_payroll_run','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_payroll_run','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_payroll_run','period',"CHAR(7)       NOT NULL");
CALL _i9_sync_col('fin_payroll_run','period',"CHAR(7)","CHAR(7)       NOT NULL");
CALL _i9_add_col('fin_payroll_run','status',"ENUM('DRAFT','CASHIER_CONFIRMED','PAID_BOOKED','DEDUCT_VERIFIED','SETTLED') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_sync_col('fin_payroll_run','status',"ENUM('DRAFT','CASHIER_CONFIRMED','PAID_BOOKED','DEDUCT_VERIFIED','SETTLED')","ENUM('DRAFT','CASHIER_CONFIRMED','PAID_BOOKED','DEDUCT_VERIFIED','SETTLED') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_add_col('fin_payroll_run','gross_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_run','gross_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_run','net_paid_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_run','net_paid_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_run','social_personal_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_run','social_personal_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_run','social_unit_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_run','social_unit_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_run','fund_personal_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_run','fund_personal_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_run','fund_unit_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_run','fund_unit_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_run','iit_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_run','iit_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_run','total_cost',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_run','total_cost',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_run','cashier_confirmed_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_payroll_run','cashier_confirmed_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_payroll_run','cashier_confirmed_at',"DATETIME      DEFAULT NULL");
CALL _i9_sync_col('fin_payroll_run','cashier_confirmed_at',"DATETIME","DATETIME      DEFAULT NULL");
CALL _i9_add_col('fin_payroll_run','pay_bank_statement_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_payroll_run','pay_bank_statement_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_payroll_run','pay_voucher_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_payroll_run','pay_voucher_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_payroll_run','settle_voucher_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_payroll_run','settle_voucher_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_payroll_run','settled_at',"DATETIME      DEFAULT NULL");
CALL _i9_sync_col('fin_payroll_run','settled_at',"DATETIME","DATETIME      DEFAULT NULL");
CALL _i9_add_col('fin_payroll_run','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_payroll_run','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('fin_payroll_run','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_payroll_run','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- fin_payroll_item
CALL _i9_add_col('fin_payroll_item','run_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_payroll_item','run_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_payroll_item','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_payroll_item','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_payroll_item','emp_no',"VARCHAR(30)   NOT NULL");
CALL _i9_sync_col('fin_payroll_item','emp_no',"VARCHAR(30)","VARCHAR(30)   NOT NULL");
CALL _i9_add_col('fin_payroll_item','emp_name',"VARCHAR(60)   NOT NULL");
CALL _i9_sync_col('fin_payroll_item','emp_name',"VARCHAR(60)","VARCHAR(60)   NOT NULL");
CALL _i9_add_col('fin_payroll_item','gross_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_item','gross_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_item','pension_personal',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_item','pension_personal',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_item','medical_personal',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_item','medical_personal',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_item','unemploy_personal',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_item','unemploy_personal',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_item','fund_personal',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_item','fund_personal',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_item','iit_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_item','iit_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_item','net_paid_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_item','net_paid_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_item','social_unit_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_item','social_unit_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_item','fund_unit_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_item','fund_unit_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_item','emp_total_cost',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_item','emp_total_cost',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_item','tax_period',"CHAR(7)       DEFAULT NULL");
CALL _i9_sync_col('fin_payroll_item','tax_period',"CHAR(7)","CHAR(7)       DEFAULT NULL");

-- fin_payroll_deduct_recon
CALL _i9_add_col('fin_payroll_deduct_recon','run_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_payroll_deduct_recon','run_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_payroll_deduct_recon','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_payroll_deduct_recon','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_payroll_deduct_recon','deduct_kind',"ENUM('SOCIAL_MEDICAL','HOUSING_FUND','IIT') NOT NULL");
CALL _i9_sync_col('fin_payroll_deduct_recon','deduct_kind',"ENUM('SOCIAL_MEDICAL','HOUSING_FUND','IIT')","ENUM('SOCIAL_MEDICAL','HOUSING_FUND','IIT') NOT NULL");
CALL _i9_add_col('fin_payroll_deduct_recon','personal_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_deduct_recon','personal_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_deduct_recon','unit_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_deduct_recon','unit_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_deduct_recon','expected_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_deduct_recon','expected_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_deduct_recon','bank_actual_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_deduct_recon','bank_actual_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_deduct_recon','diff_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_payroll_deduct_recon','diff_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_payroll_deduct_recon','bank_statement_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_payroll_deduct_recon','bank_statement_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_payroll_deduct_recon','status',"ENUM('MATCHED','MISMATCH') NOT NULL DEFAULT 'MISMATCH'");
CALL _i9_sync_col('fin_payroll_deduct_recon','status',"ENUM('MATCHED','MISMATCH')","ENUM('MATCHED','MISMATCH') NOT NULL DEFAULT 'MISMATCH'");
CALL _i9_add_col('fin_payroll_deduct_recon','verified_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_payroll_deduct_recon','verified_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_payroll_deduct_recon','verified_at',"DATETIME      DEFAULT NULL");
CALL _i9_sync_col('fin_payroll_deduct_recon','verified_at',"DATETIME","DATETIME      DEFAULT NULL");

-- fin_reimbursement
CALL _i9_add_col('fin_reimbursement','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_reimbursement','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_reimbursement','reimb_no',"VARCHAR(40)   NOT NULL");
CALL _i9_sync_col('fin_reimbursement','reimb_no',"VARCHAR(40)","VARCHAR(40)   NOT NULL");
CALL _i9_add_col('fin_reimbursement','applicant_user_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_reimbursement','applicant_user_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_reimbursement','applicant_name',"VARCHAR(60)   NOT NULL");
CALL _i9_sync_col('fin_reimbursement','applicant_name',"VARCHAR(60)","VARCHAR(60)   NOT NULL");
CALL _i9_add_col('fin_reimbursement','department',"VARCHAR(60)   DEFAULT NULL");
CALL _i9_sync_col('fin_reimbursement','department',"VARCHAR(60)","VARCHAR(60)   DEFAULT NULL");
CALL _i9_add_col('fin_reimbursement','trip_start',"DATE          DEFAULT NULL");
CALL _i9_sync_col('fin_reimbursement','trip_start',"DATE","DATE          DEFAULT NULL");
CALL _i9_add_col('fin_reimbursement','trip_end',"DATE          DEFAULT NULL");
CALL _i9_sync_col('fin_reimbursement','trip_end',"DATE","DATE          DEFAULT NULL");
CALL _i9_add_col('fin_reimbursement','submit_date',"DATE          NOT NULL");
CALL _i9_sync_col('fin_reimbursement','submit_date',"DATE","DATE          NOT NULL");
CALL _i9_add_col('fin_reimbursement','travel_days',"INT           NOT NULL DEFAULT 0");
CALL _i9_sync_col('fin_reimbursement','travel_days',"INT","INT           NOT NULL DEFAULT 0");
CALL _i9_add_col('fin_reimbursement','subsidy_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_reimbursement','subsidy_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_reimbursement','claim_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_reimbursement','claim_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_reimbursement','vat_tax_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_reimbursement','vat_tax_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_reimbursement','status',"ENUM('DRAFT','SUBMITTED','REJECTED','APPROVED','PAID','DEFERRED_NEXT','VOIDED') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_sync_col('fin_reimbursement','status',"ENUM('DRAFT','SUBMITTED','REJECTED','APPROVED','PAID','DEFERRED_NEXT','VOIDED')","ENUM('DRAFT','SUBMITTED','REJECTED','APPROVED','PAID','DEFERRED_NEXT','VOIDED') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_add_col('fin_reimbursement','approver_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_reimbursement','approver_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_reimbursement','approved_at',"DATETIME      DEFAULT NULL");
CALL _i9_sync_col('fin_reimbursement','approved_at',"DATETIME","DATETIME      DEFAULT NULL");
CALL _i9_add_col('fin_reimbursement','reject_reason',"VARCHAR(200)  DEFAULT NULL");
CALL _i9_sync_col('fin_reimbursement','reject_reason',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL");
CALL _i9_add_col('fin_reimbursement','pay_bank_statement_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_reimbursement','pay_bank_statement_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_reimbursement','pay_date',"DATE          DEFAULT NULL");
CALL _i9_sync_col('fin_reimbursement','pay_date',"DATE","DATE          DEFAULT NULL");
CALL _i9_add_col('fin_reimbursement','pay_month',"CHAR(7)       DEFAULT NULL");
CALL _i9_sync_col('fin_reimbursement','pay_month',"CHAR(7)","CHAR(7)       DEFAULT NULL");
CALL _i9_add_col('fin_reimbursement','voucher_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_reimbursement','voucher_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_reimbursement','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_reimbursement','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('fin_reimbursement','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_reimbursement','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- fin_reimbursement_item
CALL _i9_add_col('fin_reimbursement_item','reimb_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_reimbursement_item','reimb_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_reimbursement_item','zone',"ENUM('TRAVEL','EXPENSE') NOT NULL");
CALL _i9_sync_col('fin_reimbursement_item','zone',"ENUM('TRAVEL','EXPENSE')","ENUM('TRAVEL','EXPENSE') NOT NULL");
CALL _i9_add_col('fin_reimbursement_item','category',"VARCHAR(40)   NOT NULL");
CALL _i9_sync_col('fin_reimbursement_item','category',"VARCHAR(40)","VARCHAR(40)   NOT NULL");
CALL _i9_add_col('fin_reimbursement_item','account_code',"VARCHAR(20)   NOT NULL");
CALL _i9_sync_col('fin_reimbursement_item','account_code',"VARCHAR(20)","VARCHAR(20)   NOT NULL");
CALL _i9_add_col('fin_reimbursement_item','route_or_desc',"VARCHAR(160)  DEFAULT NULL");
CALL _i9_sync_col('fin_reimbursement_item','route_or_desc',"VARCHAR(160)","VARCHAR(160)  DEFAULT NULL");
CALL _i9_add_col('fin_reimbursement_item','is_tax_exempt_subsidy',"TINYINT      NOT NULL DEFAULT 0");
CALL _i9_sync_col('fin_reimbursement_item','is_tax_exempt_subsidy',"TINYINT","TINYINT      NOT NULL DEFAULT 0");
CALL _i9_add_col('fin_reimbursement_item','invoice_no',"VARCHAR(40)   DEFAULT NULL");
CALL _i9_sync_col('fin_reimbursement_item','invoice_no',"VARCHAR(40)","VARCHAR(40)   DEFAULT NULL");
CALL _i9_add_col('fin_reimbursement_item','invoice_date',"DATE          DEFAULT NULL");
CALL _i9_sync_col('fin_reimbursement_item','invoice_date',"DATE","DATE          DEFAULT NULL");
CALL _i9_add_col('fin_reimbursement_item','face_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_reimbursement_item','face_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_reimbursement_item','claim_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_reimbursement_item','claim_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_reimbursement_item','vat_deductible_tax',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_reimbursement_item','vat_deductible_tax',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_reimbursement_item','orig_file_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_reimbursement_item','orig_file_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_reimbursement_item','dup_check_status',"VARCHAR(20)   NOT NULL DEFAULT 'PENDING'");
CALL _i9_sync_col('fin_reimbursement_item','dup_check_status',"VARCHAR(20)","VARCHAR(20)   NOT NULL DEFAULT 'PENDING'");

-- fin_voucher
CALL _i9_add_col('fin_voucher','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_voucher','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_voucher','period',"CHAR(7)       NOT NULL");
CALL _i9_sync_col('fin_voucher','period',"CHAR(7)","CHAR(7)       NOT NULL");
CALL _i9_add_col('fin_voucher','voucher_word',"VARCHAR(8)    NOT NULL DEFAULT '记'");
CALL _i9_sync_col('fin_voucher','voucher_word',"VARCHAR(8)","VARCHAR(8)    NOT NULL DEFAULT '记'");
CALL _i9_add_col('fin_voucher','voucher_no',"INT           NOT NULL");
CALL _i9_sync_col('fin_voucher','voucher_no',"INT","INT           NOT NULL");
CALL _i9_add_col('fin_voucher','voucher_date',"DATE          NOT NULL");
CALL _i9_sync_col('fin_voucher','voucher_date',"DATE","DATE          NOT NULL");
CALL _i9_add_col('fin_voucher','memo',"VARCHAR(160)  NOT NULL");
CALL _i9_sync_col('fin_voucher','memo',"VARCHAR(160)","VARCHAR(160)  NOT NULL");
CALL _i9_add_col('fin_voucher','attachment_count',"INT           NOT NULL DEFAULT 0");
CALL _i9_sync_col('fin_voucher','attachment_count',"INT","INT           NOT NULL DEFAULT 0");
CALL _i9_add_col('fin_voucher','source_type',"VARCHAR(30)   NOT NULL DEFAULT 'MANUAL'");
CALL _i9_sync_col('fin_voucher','source_type',"VARCHAR(30)","VARCHAR(30)   NOT NULL DEFAULT 'MANUAL'");
CALL _i9_add_col('fin_voucher','source_id',"VARCHAR(80)   NOT NULL");
CALL _i9_sync_col('fin_voucher','source_id',"VARCHAR(80)","VARCHAR(80)   NOT NULL");
CALL _i9_add_col('fin_voucher','debit_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_voucher','debit_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_voucher','credit_total',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_voucher','credit_total',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_voucher','status',"ENUM('DRAFT','POSTED','REVERSED') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_sync_col('fin_voucher','status',"ENUM('DRAFT','POSTED','REVERSED')","ENUM('DRAFT','POSTED','REVERSED') NOT NULL DEFAULT 'DRAFT'");
CALL _i9_add_col('fin_voucher','editable_lines',"TINYINT       NOT NULL DEFAULT 0");
CALL _i9_sync_col('fin_voucher','editable_lines',"TINYINT","TINYINT       NOT NULL DEFAULT 0");
CALL _i9_add_col('fin_voucher','is_transfer',"TINYINT       NOT NULL DEFAULT 0");
CALL _i9_sync_col('fin_voucher','is_transfer',"TINYINT","TINYINT       NOT NULL DEFAULT 0");
CALL _i9_add_col('fin_voucher','reversed_from_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_voucher','reversed_from_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_voucher','reverse_reason',"VARCHAR(200)  DEFAULT NULL");
CALL _i9_sync_col('fin_voucher','reverse_reason',"VARCHAR(200)","VARCHAR(200)  DEFAULT NULL");
CALL _i9_add_col('fin_voucher','created_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_voucher','created_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_voucher','posted_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_voucher','posted_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_voucher','posted_at',"DATETIME      DEFAULT NULL");
CALL _i9_sync_col('fin_voucher','posted_at',"DATETIME","DATETIME      DEFAULT NULL");
CALL _i9_add_col('fin_voucher','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_voucher','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_add_col('fin_voucher','updated_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_voucher','updated_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

-- fin_voucher_line
CALL _i9_add_col('fin_voucher_line','voucher_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_voucher_line','voucher_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_voucher_line','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_voucher_line','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_voucher_line','period',"CHAR(7)       NOT NULL");
CALL _i9_sync_col('fin_voucher_line','period',"CHAR(7)","CHAR(7)       NOT NULL");
CALL _i9_add_col('fin_voucher_line','line_no',"INT           NOT NULL");
CALL _i9_sync_col('fin_voucher_line','line_no',"INT","INT           NOT NULL");
CALL _i9_add_col('fin_voucher_line','summary',"VARCHAR(160)  NOT NULL");
CALL _i9_sync_col('fin_voucher_line','summary',"VARCHAR(160)","VARCHAR(160)  NOT NULL");
CALL _i9_add_col('fin_voucher_line','account_code',"VARCHAR(20)   NOT NULL");
CALL _i9_sync_col('fin_voucher_line','account_code',"VARCHAR(20)","VARCHAR(20)   NOT NULL");
CALL _i9_add_col('fin_voucher_line','bank_account_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_voucher_line','bank_account_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_voucher_line','counterparty_type',"ENUM('NONE','CUSTOMER','SUPPLIER','EMPLOYEE') NOT NULL DEFAULT 'NONE'");
CALL _i9_sync_col('fin_voucher_line','counterparty_type',"ENUM('NONE','CUSTOMER','SUPPLIER','EMPLOYEE')","ENUM('NONE','CUSTOMER','SUPPLIER','EMPLOYEE') NOT NULL DEFAULT 'NONE'");
CALL _i9_add_col('fin_voucher_line','counterparty_id',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_voucher_line','counterparty_id',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_voucher_line','counterparty_name',"VARCHAR(120)  DEFAULT NULL");
CALL _i9_sync_col('fin_voucher_line','counterparty_name',"VARCHAR(120)","VARCHAR(120)  DEFAULT NULL");
CALL _i9_add_col('fin_voucher_line','currency',"CHAR(3)       NOT NULL DEFAULT 'CNY'");
CALL _i9_sync_col('fin_voucher_line','currency',"CHAR(3)","CHAR(3)       NOT NULL DEFAULT 'CNY'");
CALL _i9_add_col('fin_voucher_line','orig_amount',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_voucher_line','orig_amount',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_voucher_line','exchange_rate',"DECIMAL(15,6) DEFAULT NULL");
CALL _i9_sync_col('fin_voucher_line','exchange_rate',"DECIMAL(15,6)","DECIMAL(15,6) DEFAULT NULL");
CALL _i9_add_col('fin_voucher_line','debit',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_voucher_line','debit',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_voucher_line','credit',"DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_sync_col('fin_voucher_line','credit',"DECIMAL(15,2)","DECIMAL(15,2) NOT NULL DEFAULT 0.00");
CALL _i9_add_col('fin_voucher_line','cash_flow_code',"VARCHAR(20)   DEFAULT NULL");
CALL _i9_sync_col('fin_voucher_line','cash_flow_code',"VARCHAR(20)","VARCHAR(20)   DEFAULT NULL");

-- fin_report_snapshot
CALL _i9_add_col('fin_report_snapshot','company_id',"BIGINT        NOT NULL");
CALL _i9_sync_col('fin_report_snapshot','company_id',"BIGINT","BIGINT        NOT NULL");
CALL _i9_add_col('fin_report_snapshot','period',"CHAR(7)       NOT NULL");
CALL _i9_sync_col('fin_report_snapshot','period',"CHAR(7)","CHAR(7)       NOT NULL");
CALL _i9_add_col('fin_report_snapshot','report_kind',"ENUM('MONTH','QUARTER','YEAR') NOT NULL DEFAULT 'MONTH'");
CALL _i9_sync_col('fin_report_snapshot','report_kind',"ENUM('MONTH','QUARTER','YEAR')","ENUM('MONTH','QUARTER','YEAR') NOT NULL DEFAULT 'MONTH'");
CALL _i9_add_col('fin_report_snapshot','data_json',"JSON          NOT NULL");
CALL _i9_sync_col('fin_report_snapshot','data_json',"JSON","JSON          NOT NULL");
CALL _i9_add_col('fin_report_snapshot','check_passed',"TINYINT       NOT NULL DEFAULT 1");
CALL _i9_sync_col('fin_report_snapshot','check_passed',"TINYINT","TINYINT       NOT NULL DEFAULT 1");
CALL _i9_add_col('fin_report_snapshot','xlsx_file_url',"VARCHAR(500)  DEFAULT NULL");
CALL _i9_sync_col('fin_report_snapshot','xlsx_file_url',"VARCHAR(500)","VARCHAR(500)  DEFAULT NULL");
CALL _i9_add_col('fin_report_snapshot','created_by',"BIGINT        DEFAULT NULL");
CALL _i9_sync_col('fin_report_snapshot','created_by',"BIGINT","BIGINT        DEFAULT NULL");
CALL _i9_add_col('fin_report_snapshot','created_at',"DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");
CALL _i9_sync_col('fin_report_snapshot','created_at',"DATETIME","DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP");

-- —— 索引补齐(init.sql 里 KEY→_i9_add_index / UNIQUE KEY→_i9_add_unique;索引已存在则跳过) ——
-- 判重只看索引名:同名但列不同的老索引不会被重建(保守,不动存量);同列不同名会多出一条冗余索引(无害)。
-- 唯一索引若因存量重复值加不上,_i9_add_unique 的 CONTINUE HANDLER 只告警不中断发版。
-- sys_user
CALL _i9_add_unique('sys_user','uk_username','`username`');

-- sys_dict
CALL _i9_add_index('sys_dict','idx_type','`type`');
CALL _i9_add_unique('sys_dict','uk_dict_type_label','`type`,`label`');

-- supplier_account
CALL _i9_add_unique('supplier_account','uk_account','`account`');

-- factory
CALL _i9_add_unique('factory','uk_factory_no','`factory_no`');
CALL _i9_add_unique('factory','uk_factory_display_no','`display_no`');
CALL _i9_add_index('factory','idx_type','`type`');
CALL _i9_add_index('factory','idx_status','`status`,`deleted`');

-- factory_contact
CALL _i9_add_index('factory_contact','idx_factory','`factory_id`');

-- customer
CALL _i9_add_unique('customer','uk_customer_no','`customer_no`');
CALL _i9_add_index('customer','idx_type','`type`');
CALL _i9_add_index('customer','idx_grade','`grade`');
CALL _i9_add_index('customer','idx_status','`status`,`deleted`');

-- customer_contact
CALL _i9_add_index('customer_contact','idx_customer','`customer_id`');

-- customer_bank
CALL _i9_add_index('customer_bank','idx_customer','`customer_id`');

-- customer_express
CALL _i9_add_index('customer_express','idx_customer','`customer_id`');

-- customer_grant
CALL _i9_add_unique('customer_grant','uk_cust_user','`customer_id`,`user_id`');
CALL _i9_add_index('customer_grant','idx_user','`user_id`');

-- sample_garment
CALL _i9_add_index('sample_garment','idx_company_id','`company_id`');
CALL _i9_add_unique('sample_garment','uk_sample_no','`sample_no`');
CALL _i9_add_index('sample_garment','idx_customer','`customer_id`');
CALL _i9_add_index('sample_garment','idx_patternmaker','`patternmaker_id`');
CALL _i9_add_index('sample_garment','idx_status','`status`,`deleted`');

-- sample_quote_source
CALL _i9_add_index('sample_quote_source','idx_imported_sample','`sample_id`,`quote_id`');

-- sample_material
CALL _i9_add_index('sample_material','idx_sample','`sample_id`');

-- sample_ship_round
CALL _i9_add_index('sample_ship_round','idx_sample','`sample_id`');

-- sample_version
CALL _i9_add_index('sample_version','idx_sample_version','`sample_id`,`version`');

-- quote_user_hidden
CALL _i9_add_index('quote_user_hidden','idx_quote_hidden_user','`company_id`,`user_id`');

-- quotation
CALL _i9_add_index('quotation','idx_company_id','`company_id`');
CALL _i9_add_unique('quotation','uk_quote_no','`quote_no`');
CALL _i9_add_index('quotation','idx_customer','`customer_id`');
CALL _i9_add_index('quotation','idx_status','`status`,`deleted`');

-- quotation_item
CALL _i9_add_index('quotation_item','idx_quote','`quote_id`');

-- quotation_fee
CALL _i9_add_index('quotation_fee','idx_quote','`quote_id`');

-- order_main
CALL _i9_add_index('order_main','idx_company_id','`company_id`');
CALL _i9_add_unique('order_main','uk_order_no','`order_no`');
CALL _i9_add_index('order_main','idx_customer','`customer_id`');
CALL _i9_add_index('order_main','idx_status','`status`,`deleted`');

-- order_size_matrix
CALL _i9_add_unique('order_size_matrix','uk_order','`order_id`');

-- order_material
CALL _i9_add_index('order_material','idx_order','`order_id`');

-- order_shipment
CALL _i9_add_index('order_shipment','idx_order','`order_id`');

-- contract
CALL _i9_add_index('contract','idx_company_id','`company_id`');
CALL _i9_add_unique('contract','uk_contract_no','`contract_no`');
CALL _i9_add_index('contract','idx_factory','`factory_id`');
CALL _i9_add_index('contract','idx_order','`order_id`');
CALL _i9_add_index('contract','idx_portal_status','`portal_status`');

-- contract_material
CALL _i9_add_index('contract_material','idx_contract','`contract_id`');
CALL _i9_add_index('contract_material','idx_order_material','`order_material_id`');

-- contract_shipment
CALL _i9_add_index('contract_shipment','idx_contract','`contract_id`');

-- contract_shipment_item
CALL _i9_add_index('contract_shipment_item','idx_shipment','`shipment_id`');

-- contract_portal_log
CALL _i9_add_index('contract_portal_log','idx_contract','`contract_id`');

-- reconciliation
CALL _i9_add_index('reconciliation','idx_company_id','`company_id`');
CALL _i9_add_unique('reconciliation','uk_reconcile_no','`reconcile_no`');
CALL _i9_add_index('reconciliation','idx_invoice_no','`invoice_no`');
CALL _i9_add_index('reconciliation','idx_invoice_group','`invoice_group`');
CALL _i9_add_index('reconciliation','idx_contract','`contract_id`');
CALL _i9_add_index('reconciliation','idx_factory','`factory_id`');
CALL _i9_add_index('reconciliation','idx_style_no','`style_no`');
CALL _i9_add_index('reconciliation','idx_patternmaker','`patternmaker_id`');
CALL _i9_add_index('reconciliation','idx_status','`status`,`deleted`');

-- purchase_invoice_number
CALL _i9_add_index('purchase_invoice_number','idx_reconcile_id','`reconcile_id`');

-- reconciliation_shipment
CALL _i9_add_index('reconciliation_shipment','idx_reconcile','`reconcile_id`');

-- reconciliation_expense_item
CALL _i9_add_index('reconciliation_expense_item','idx_reconcile','`reconcile_id`');

-- reconciliation_labor_item
CALL _i9_add_index('reconciliation_labor_item','idx_reconcile','`reconcile_id`');
CALL _i9_add_index('reconciliation_labor_item','idx_sample','`sample_id`');

-- prepayment
CALL _i9_add_index('prepayment','idx_company_id','`company_id`');
CALL _i9_add_index('prepayment','idx_factory','`factory_id`');

-- prepayment_slip_revision
CALL _i9_add_unique('prepayment_slip_revision','uk_prepay_slip_revision','`prepayment_id`,`slip_key`,`revision`');

-- prepayment_contract
CALL _i9_add_unique('prepayment_contract','uk_prepay_contract','`prepayment_id`,`contract_id`');
CALL _i9_add_index('prepayment_contract','idx_contract','`contract_id`');

-- payment_request
CALL _i9_add_index('payment_request','idx_company_id','`company_id`');
CALL _i9_add_unique('payment_request','uk_pr_no','`pr_no`');
CALL _i9_add_index('payment_request','idx_reconcile','`reconcile_id`');
CALL _i9_add_index('payment_request','idx_pr_contract','`contract_id`');
CALL _i9_add_index('payment_request','idx_factory','`factory_id`');
CALL _i9_add_index('payment_request','idx_approval_status','`approval_status`,`deleted`');

-- payment_offset
CALL _i9_add_index('payment_offset','idx_offset_pr','`pr_id`,`reversed_at`');
CALL _i9_add_index('payment_offset','idx_offset_source','`prepayment_id`,`reversed_at`');

-- payment_record
CALL _i9_add_index('payment_record','idx_pr','`pr_id`');

-- payment_request_line
CALL _i9_add_index('payment_request_line','idx_pr','`pr_id`,`deleted`');
CALL _i9_add_index('payment_request_line','idx_invoice_no','`invoice_no`');

-- settlement
CALL _i9_add_index('settlement','idx_company_id','`company_id`');
CALL _i9_add_index('settlement','idx_cost_company_id','`cost_company_id`');
CALL _i9_add_unique('settlement','uk_settlement_no','`settlement_no`');
CALL _i9_add_index('settlement','idx_order','`order_id`');
CALL _i9_add_index('settlement','idx_status','`status`,`deleted`');
CALL _i9_add_index('settlement','idx_style_no','`style_no`');

-- settlement_refund_entry
CALL _i9_add_unique('settlement_refund_entry','uk_refund_request','`settlement_id`,`request_key`');

-- invoice_check_document
CALL _i9_add_index('invoice_check_document','idx_check_invoice','`invoice_id`');

-- settlement_cost
CALL _i9_add_index('settlement_cost','idx_settlement','`settlement_id`');

-- settlement_receipt
CALL _i9_add_unique('settlement_receipt','uk_settle_source_receipt','`settlement_id`,`source_receipt_id`');
CALL _i9_add_index('settlement_receipt','idx_settlement','`settlement_id`');

-- export_invoice
CALL _i9_add_index('export_invoice','idx_company_id','`company_id`');
CALL _i9_add_unique('export_invoice','uk_invoice_no','`invoice_no`');
CALL _i9_add_index('export_invoice','idx_customer','`customer_id`');

-- export_tax_declaration
CALL _i9_add_index('export_tax_declaration','idx_tax_company_contract','`company_id`,`contract_no`');
CALL _i9_add_index('export_tax_declaration','idx_tax_company_date','`company_id`,`export_date`');

-- domestic_invoice
CALL _i9_add_unique('domestic_invoice','uk_domestic_no','`company_id`,`invoice_no`');

-- domestic_invoice_order
CALL _i9_add_unique('domestic_invoice_order','uk_domestic_link','`invoice_id`,`order_id`');
CALL _i9_add_index('domestic_invoice_order','idx_domestic_order','`order_id`');

-- domestic_receipt
CALL _i9_add_index('domestic_receipt','idx_domestic_offset','`company_id`,`export_invoice_id`,`voided_at`');
CALL _i9_add_index('domestic_receipt','idx_domestic_receipt','`invoice_id`,`bank_ref`');

-- export_invoice_item
CALL _i9_add_index('export_invoice_item','idx_invoice','`invoice_id`');
CALL _i9_add_index('export_invoice_item','idx_order','`order_id`');

-- invoice_receipt
CALL _i9_add_index('invoice_receipt','idx_invoice','`invoice_id`');

-- invoice_receipt_fee
CALL _i9_add_unique('invoice_receipt_fee','uk_receipt_fee_kind','`receipt_id`,`fee_type`');
CALL _i9_add_index('invoice_receipt_fee','idx_fee_invoice','`invoice_id`');

-- order_revision
CALL _i9_add_index('order_revision','idx_order_revision','`order_id`,`state`');

-- contract_revision
CALL _i9_add_index('contract_revision','idx_contract_revision','`contract_id`,`state`');
CALL _i9_add_index('contract_revision','idx_contract_revision_company','`company_id`,`state`');

-- change_log
CALL _i9_add_index('change_log','idx_biz','`biz_type`,`biz_id`');

-- sys_config
CALL _i9_add_unique('sys_config','uk_cfg_key','`cfg_key`');

-- customs_doc
CALL _i9_add_index('customs_doc','idx_company_id','`company_id`');
CALL _i9_add_index('customs_doc','idx_customer','`customer_id`');

-- customs_doc_order
CALL _i9_add_unique('customs_doc_order','uk_doc_order','`doc_id`,`order_id`');
CALL _i9_add_index('customs_doc_order','idx_order','`order_id`');

-- company_profile
CALL _i9_add_index('company_profile','idx_default','`is_default`,`deleted`');

-- feedback
CALL _i9_add_index('feedback','idx_status','`status`,`deleted`');
CALL _i9_add_index('feedback','idx_user','`user_id`,`deleted`');

-- error_log
CALL _i9_add_unique('error_log','uk_fingerprint','`fingerprint`');
CALL _i9_add_index('error_log','idx_status','`status`,`last_seen`');

-- export_tax_invoice_line
CALL _i9_add_unique('export_tax_invoice_line','uk_tax_inv_line','`company_id`,`invoice_no`,`line_seq`');
CALL _i9_add_index('export_tax_invoice_line','idx_tax_inv_company_contract','`company_id`,`contract_no`');
CALL _i9_add_index('export_tax_invoice_line','idx_tax_inv_company_date','`company_id`,`issue_date`');
CALL _i9_add_index('export_tax_invoice_line','idx_tax_inv_company_match','`company_id`,`match_source`');
CALL _i9_add_index('export_tax_invoice_line','idx_etil_fin_inv','`tax_invoice_id`');

-- bank_refund_statement
CALL _i9_add_unique('bank_refund_statement','uk_bank_refund_serial','`company_id`,`bank_serial_no`');
CALL _i9_add_unique('bank_refund_statement','uk_brs_fin_stmt','`fin_statement_id`');
CALL _i9_add_index('bank_refund_statement','idx_bank_refund_company_status','`company_id`,`match_status`,`tx_date`');

-- export_tax_refund_match
CALL _i9_add_unique('export_tax_refund_match','uk_tax_match_bank_contract','`company_id`,`bank_statement_id`,`contract_no`');
CALL _i9_add_index('export_tax_refund_match','idx_tax_match_company_contract','`company_id`,`contract_no`');

-- fin_account
CALL _i9_add_unique('fin_account','uk_fin_acct','`company_id`,`code`');
CALL _i9_add_index('fin_account','idx_fin_acct_cat','`company_id`,`category`,`enabled`');

-- fin_period
CALL _i9_add_unique('fin_period','uk_fin_period','`company_id`,`period`');

-- fin_bank_account
CALL _i9_add_unique('fin_bank_account','uk_fin_bank_code','`company_id`,`account_code`');
CALL _i9_add_index('fin_bank_account','idx_fin_bank_hash','`company_id`,`account_no_hash`');

-- fin_opening_balance
CALL _i9_add_index('fin_opening_balance','idx_fin_open','`company_id`,`period`,`account_code`');

-- fin_bank_statement
CALL _i9_add_unique('fin_bank_statement','uk_fin_bank_stmt','`company_id`,`bank_account_id`,`serial_no`,`direction`,`amount`');
CALL _i9_add_index('fin_bank_statement','idx_fin_bk_cp','`company_id`,`tx_date`,`counterparty_name`');

-- fin_bank_dispatch_log
CALL _i9_add_index('fin_bank_dispatch_log','idx_fin_disp_stmt','`statement_id`');

-- fin_tax_invoice
CALL _i9_add_unique('fin_tax_invoice','uk_fin_tax_inv','`company_id`,`invoice_no`');
CALL _i9_add_index('fin_tax_invoice','idx_fin_inv_period','`company_id`,`issue_date`,`usage_type`');
CALL _i9_add_index('fin_tax_invoice','idx_fin_inv_contract','`company_id`,`contract_no`');

-- fin_invoice_original
CALL _i9_add_unique('fin_invoice_original','uk_fin_inv_orig_hash','`company_id`,`file_hash`');
CALL _i9_add_index('fin_invoice_original','idx_fin_inv_orig_no','`company_id`,`invoice_no`');

-- fin_vat_tick_batch
CALL _i9_add_unique('fin_vat_tick_batch','uk_fin_vat_batch','`company_id`,`batch_no`');

-- fin_refund_filing_batch
CALL _i9_add_unique('fin_refund_filing_batch','uk_fin_rf_batch','`company_id`,`filing_period`,`batch_no`');

-- fin_refund_filing_line
CALL _i9_add_index('fin_refund_filing_line','idx_fin_rfl_batch','`batch_id`');
CALL _i9_add_index('fin_refund_filing_line','idx_fin_rfl_inv','`company_id`,`invoice_no`');

-- fin_payroll_fixed
CALL _i9_add_unique('fin_payroll_fixed','uk_fin_pay_fixed','`company_id`,`emp_no`');

-- fin_payroll_run
CALL _i9_add_unique('fin_payroll_run','uk_fin_pay_run','`company_id`,`period`');

-- fin_payroll_item
CALL _i9_add_unique('fin_payroll_item','uk_fin_pay_item','`run_id`,`emp_no`');

-- fin_payroll_deduct_recon
CALL _i9_add_unique('fin_payroll_deduct_recon','uk_fin_pay_ded','`run_id`,`deduct_kind`');

-- fin_reimbursement
CALL _i9_add_unique('fin_reimbursement','uk_fin_reimb_no','`company_id`,`reimb_no`');
CALL _i9_add_index('fin_reimbursement','idx_fin_reimb_paym','`company_id`,`pay_month`');

-- fin_reimbursement_item
CALL _i9_add_index('fin_reimbursement_item','idx_fin_reimb_item_inv','`invoice_no`');

-- fin_voucher
CALL _i9_add_unique('fin_voucher','uk_fin_vch_no','`company_id`,`period`,`voucher_word`,`voucher_no`');
CALL _i9_add_unique('fin_voucher','uk_fin_vch_src','`company_id`,`source_type`,`source_id`');

-- fin_voucher_line
CALL _i9_add_index('fin_voucher_line','idx_fin_vl_acct','`company_id`,`period`,`account_code`');
CALL _i9_add_index('fin_voucher_line','idx_fin_vl_bank','`company_id`,`bank_account_id`,`period`');
CALL _i9_add_index('fin_voucher_line','idx_fin_vl_party','`company_id`,`counterparty_type`,`counterparty_id`,`account_code`');

-- fin_report_snapshot
CALL _i9_add_index('fin_report_snapshot','idx_fin_rep_snap','`company_id`,`period`,`report_kind`');

-- ▲▲ AUTO-GENERATED COLUMN SYNC ▲▲

-- ═══════════════ 新增表（CREATE TABLE IF NOT EXISTS 原生幂等）═══════════════

-- 合同发货批次（逐批锁价）
CREATE TABLE IF NOT EXISTS `contract_shipment` (
  `id`                  BIGINT        NOT NULL AUTO_INCREMENT,
  `contract_id`         BIGINT        NOT NULL,
  `ship_no`             VARCHAR(30)   DEFAULT NULL COMMENT '发货单号 FH-款号-序号',
  `qty`                 DECIMAL(15,4) NOT NULL COMMENT '本批发货数量',
  `snapshot_unit_price` DECIMAL(15,4) DEFAULT NULL COMMENT '逐批锁定单价(发货当时合同单价快照)',
  `amount`              DECIMAL(15,4) DEFAULT NULL COMMENT '本批金额',
  `ship_date`           DATE          DEFAULT NULL,
  `operator`            VARCHAR(50)   DEFAULT NULL COMMENT '发货供应商账号',
  `created_at`          DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_contract` (`contract_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='合同发货批次（逐批锁价）';

-- 无合同空白对账单·费用明细
CREATE TABLE IF NOT EXISTS `reconciliation_expense_item` (
  `id`           BIGINT        NOT NULL AUTO_INCREMENT,
  `reconcile_id` BIGINT        NOT NULL,
  `expense_name` VARCHAR(200)  NOT NULL COMMENT '费用项目/事由',
  `amount`       DECIMAL(15,4) NOT NULL,
  `style_no`     VARCHAR(60)   DEFAULT NULL COMMENT '相关款号(可空)',
  `attach_url`   VARCHAR(500)  DEFAULT NULL COMMENT '附件(收据/无票说明)',
  PRIMARY KEY (`id`),
  KEY `idx_reconcile` (`reconcile_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='无合同空白对账单·费用明细';

-- 工时对账明细（多款合并·样衣工时快照）
CREATE TABLE IF NOT EXISTS `reconciliation_labor_item` (
  `id`               BIGINT        NOT NULL AUTO_INCREMENT,
  `reconcile_id`     BIGINT        NOT NULL,
  `sample_id`        BIGINT        NOT NULL COMMENT '关联样衣',
  `sample_no`        VARCHAR(30)   DEFAULT NULL,
  `style_no`         VARCHAR(100)  DEFAULT NULL COMMENT '客户款号',
  `piece_count`      INT           DEFAULT NULL COMMENT '件数(快照)',
  `labor_unit_price` DECIMAL(12,2) DEFAULT NULL COMMENT '工时单价(快照)',
  `labor_amount`     DECIMAL(14,2) DEFAULT NULL COMMENT '工时金额(快照)',
  PRIMARY KEY (`id`),
  KEY `idx_reconcile` (`reconcile_id`),
  KEY `idx_sample` (`sample_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='工时对账明细（多款合并·样衣工时快照）';

-- 本司主体（PDF抬头/合同甲方/开票抬头取数）
CREATE TABLE IF NOT EXISTS `company_profile` (
  `id`           BIGINT       NOT NULL AUTO_INCREMENT,
  `name`         VARCHAR(100) NOT NULL COMMENT '公司全称(PDF抬头/合同甲方/开票抬头)',
  `short_name`   VARCHAR(50)  DEFAULT NULL,
  `address`      VARCHAR(200) DEFAULT NULL,
  `phone`        VARCHAR(30)  DEFAULT NULL,
  `tax_no`       VARCHAR(30)  DEFAULT NULL COMMENT '税号',
  `bank_name`    VARCHAR(100) DEFAULT NULL,
  `bank_account` VARCHAR(40)  DEFAULT NULL,
  `legal_rep`    VARCHAR(50)  DEFAULT NULL COMMENT '法定代表人',
  `logo_url`     VARCHAR(500) DEFAULT NULL,
  `is_default`   TINYINT      NOT NULL DEFAULT 0 COMMENT '1=默认主体',
  `remark`       VARCHAR(200) DEFAULT NULL,
  `deleted`      TINYINT      NOT NULL DEFAULT 0,
  `created_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_default` (`is_default`,`deleted`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='本司主体';

-- ═══════════════ 新增列 ═══════════════

-- 工厂：附加身份（工厂双身份）
CALL _i9_add_col('factory','extra_types',"VARCHAR(100) DEFAULT NULL COMMENT '附加身份(逗号分隔,工厂双身份)'");

-- 金额阈值审批（报价 / 订单 / 合同 三处同构）
CALL _i9_add_col('quotation','approval_status',"ENUM('NONE','PENDING','APPROVED') NOT NULL DEFAULT 'NONE' COMMENT '金额阈值审批'");
CALL _i9_add_col('quotation','approved_by',"BIGINT DEFAULT NULL");
CALL _i9_add_col('quotation','approved_at',"DATETIME DEFAULT NULL");
CALL _i9_add_col('order_main','approval_status',"ENUM('NONE','PENDING','APPROVED') NOT NULL DEFAULT 'NONE' COMMENT '金额阈值审批'");
CALL _i9_add_col('order_main','approved_by',"BIGINT DEFAULT NULL");
CALL _i9_add_col('order_main','approved_at',"DATETIME DEFAULT NULL");
CALL _i9_add_col('contract','approval_status',"ENUM('NONE','PENDING','APPROVED') NOT NULL DEFAULT 'NONE' COMMENT '金额阈值审批'");
CALL _i9_add_col('contract','approved_by',"BIGINT DEFAULT NULL");
CALL _i9_add_col('contract','approved_at',"DATETIME DEFAULT NULL");

-- 合同：撤销推送后修改重推标记
CALL _i9_add_col('contract','revised',"TINYINT NOT NULL DEFAULT 0 COMMENT '撤销推送后修改重推标记(盖章后清零)'");

-- 合同：两类编辑页扩展字段（设计稿 04-合同 v1.3）
CALL _i9_add_col('contract','sign_place',"VARCHAR(100) DEFAULT NULL COMMENT '签约地点(默认本司地址)'");
CALL _i9_add_col('contract','sign_date',"DATE DEFAULT NULL COMMENT '签约日期(默认今天)'");
CALL _i9_add_col('contract','company_id',"BIGINT DEFAULT NULL COMMENT '乙方/委托方=本司主体(company_profile)'");
CALL _i9_add_col('contract','company_rep',"VARCHAR(50) DEFAULT NULL COMMENT '乙方/委托方代表(默认登录业务员)'");
CALL _i9_add_col('contract','guarantor',"VARCHAR(50) DEFAULT NULL COMMENT '担保人(丙方,选填)'");
CALL _i9_add_col('contract','guarantor_id_photo',"VARCHAR(500) DEFAULT NULL COMMENT '担保人身份证照片URL(选填)'");
CALL _i9_add_col('contract','delivery_deadline',"DATE DEFAULT NULL COMMENT '交货期限(加工=订单交期-10天/材料=-45天)'");
CALL _i9_add_col('contract','style_nos',"VARCHAR(500) DEFAULT NULL COMMENT '关联款号(多选逗号分隔)'");
CALL _i9_add_col('contract','price_includes',"JSON DEFAULT NULL COMMENT '价格包含项勾选(加工合同,汇入PDF)'");
CALL _i9_add_col('contract','vat_rate',"DECIMAL(5,2) DEFAULT NULL COMMENT '增值税%(加工默认13,含税不另计)'");
CALL _i9_add_col('contract','price_other',"VARCHAR(200) DEFAULT NULL COMMENT '价格包含项·其他说明'");
CALL _i9_add_col('contract','terms_json',"JSON DEFAULT NULL COMMENT '合同条款模板填空(key→条款文本)'");

-- 合同材料明细：编辑页扩展列（分色/分码/款号/行交期/照片）
CALL _i9_add_col('contract_material','color',"VARCHAR(50) DEFAULT NULL COMMENT '颜色(分色行)'");
CALL _i9_add_col('contract_material','size',"VARCHAR(30) DEFAULT NULL COMMENT '尺码/码(分码行)'");
CALL _i9_add_col('contract_material','style_no',"VARCHAR(50) DEFAULT NULL COMMENT '款号(多款号同表随行标注)'");
CALL _i9_add_col('contract_material','delivery_date',"DATE DEFAULT NULL COMMENT '行交货期限(材料默认=款交期-45天)'");
CALL _i9_add_col('contract_material','photo_url',"VARCHAR(500) DEFAULT NULL COMMENT '材料照片URL'");

-- 对账单：工时对账 / 整单退回相关
CALL _i9_add_col('reconciliation','sub_type',"VARCHAR(20) DEFAULT NULL COMMENT '无合同子类型:EXPENSE/CASH_NO_INVOICE/PREPAY'");
CALL _i9_add_col('reconciliation','patternmaker_id',"BIGINT DEFAULT NULL COMMENT '工时对账受款方版师'");
CALL _i9_add_col('reconciliation','patternmaker_name',"VARCHAR(50) DEFAULT NULL");
CALL _i9_add_col('reconciliation','currency',"VARCHAR(10) NOT NULL DEFAULT 'CNY' COMMENT '工时单价币种'");
CALL _i9_add_col('reconciliation','period',"VARCHAR(20) DEFAULT NULL COMMENT '归属账期(按月合并如2026-07)'");
CALL _i9_add_col('reconciliation','review_remark',"VARCHAR(500) DEFAULT NULL COMMENT '主管复核批注/整单退回原因'");

-- 对账明细批次：一单多合同 / 逐批批注
CALL _i9_add_col('reconciliation_shipment','contract_id',"BIGINT DEFAULT NULL COMMENT '一单多合同:本批次来源合同'");
CALL _i9_add_col('reconciliation_shipment','style_no',"VARCHAR(60) DEFAULT NULL COMMENT '一单多合同:本批次款号'");
CALL _i9_add_col('reconciliation_shipment','remark',"VARCHAR(200) DEFAULT NULL COMMENT '逐批批注'");

-- 结算：退税测算 / 客户维度
CALL _i9_add_col('settlement','refund_status',"VARCHAR(20) NOT NULL DEFAULT 'ESTIMATED' COMMENT '退税状态:ESTIMATED预估/RECEIVED到账'");
CALL _i9_add_col('settlement','customer_name',"VARCHAR(100) DEFAULT NULL COMMENT '中间商客户(利润按客户维度汇总)'");

-- 结算成本明细：各行税率
CALL _i9_add_col('settlement_cost','tax_rate',"DECIMAL(5,2) NOT NULL DEFAULT 13 COMMENT '该行税率%(有票按此换不含税)'");

-- ═══════════════ 修改既有列（枚举扩值 / 放宽约束 / 加宽长度）═══════════════

-- 对账类型新增 LABOR（工时对账）
CALL _i9_modify_col('reconciliation','type',"ENUM('CONTRACT','NO_CONTRACT','LABOR') NOT NULL DEFAULT 'CONTRACT'");
-- 款号加宽到 200（工时对账「款A 等N款」）
CALL _i9_modify_col('reconciliation','style_no',"VARCHAR(200) DEFAULT NULL COMMENT '款号(合同→订单带出,供检索;工时对账为「款A 等N款」)'");
-- 工厂放宽为可空（工时对账受款方为版师，无工厂）
CALL _i9_modify_col('reconciliation','factory_id',"BIGINT DEFAULT NULL COMMENT '供应商对账=加工厂/供应商;工时对账为空'");
-- 合同号加宽到 40：补料合同号「补料-母合同号-序号」超过 VARCHAR(20) 会插入失败(500)
CALL _i9_modify_col('contract','contract_no',"VARCHAR(40) NOT NULL COMMENT 'HT-YYYYMMDD-001；补料合同为「补料-母合同号-序号」故留 40'");

-- ═══════════════ 索引 ═══════════════
CALL _i9_add_index('reconciliation','idx_patternmaker','`patternmaker_id`');

-- 发票号原为唯一键(防重复报销/重复付款)。2026-10 #135 合并开票后改普通索引(见本文件前段的 DROP),
-- 查重改到程序里加锁做;这里不能再补唯一键,否则每次发版又把它加回来、合并开票必撞 1062
CALL _i9_add_index('reconciliation','idx_invoice_no','`invoice_no`');

-- ═══════════════ 配置 / 种子（INSERT IGNORE 幂等）═══════════════
INSERT IGNORE INTO `sys_config` (`cfg_key`,`cfg_value`,`remark`) VALUES
('approval.quote.threshold',    '0', '报价审批阈值(人民币合计,0=不启用)'),
('approval.order.threshold',    '0', '订单审批阈值(订单金额,0=不启用)'),
('approval.contract.threshold', '0', '合同审批阈值(合同金额,0=不启用)');

INSERT IGNORE INTO `company_profile` (`id`,`name`,`short_name`,`is_default`) VALUES
(1, 'I9 服装制造有限公司', 'I9', 1);

-- ── 用户反馈 / 系统报错记录(CREATE TABLE IF NOT EXISTS 原生幂等)──
CREATE TABLE IF NOT EXISTS `feedback` (
  `id`         BIGINT       NOT NULL AUTO_INCREMENT,
  `user_id`    BIGINT       NOT NULL COMMENT '提交用户',
  `username`   VARCHAR(50)  DEFAULT NULL COMMENT '提交人(快照)',
  `content`    TEXT         NOT NULL COMMENT '问题描述',
  `images`     TEXT         DEFAULT NULL COMMENT '图片URL(JSON数组)',
  `page_url`   VARCHAR(255) DEFAULT NULL COMMENT '提交页面',
  `status`     ENUM('PENDING','HANDLED') NOT NULL DEFAULT 'PENDING',
  `reply`      VARCHAR(500) DEFAULT NULL COMMENT '处理回复',
  `deleted`    TINYINT      NOT NULL DEFAULT 0,
  `created_at` DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_status` (`status`,`deleted`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户反馈';

CREATE TABLE IF NOT EXISTS `error_log` (
  `id`          BIGINT        NOT NULL AUTO_INCREMENT,
  `fingerprint` VARCHAR(40)   NOT NULL COMMENT '去重指纹',
  `method`      VARCHAR(10)   NOT NULL,
  `path`        VARCHAR(255)  NOT NULL,
  `status_code` INT           NOT NULL DEFAULT 500,
  `code`        INT           NOT NULL DEFAULT 5000 COMMENT '业务返回码',
  `error_type`  VARCHAR(100)  DEFAULT NULL COMMENT '异常类型',
  `message`     VARCHAR(1000) DEFAULT NULL,
  `stack`       TEXT          DEFAULT NULL COMMENT '堆栈(仅未捕获/500)',
  `req_input`   TEXT          DEFAULT NULL COMMENT '输入上下文(query/params/body脱敏)',
  `resp_output` TEXT          DEFAULT NULL COMMENT '输出(code/msg)',
  `user_id`     BIGINT        DEFAULT NULL,
  `username`    VARCHAR(50)   DEFAULT NULL,
  `ip`          VARCHAR(45)   DEFAULT NULL,
  `count`       INT           NOT NULL DEFAULT 1 COMMENT '同类累计次数',
  `status`      ENUM('OPEN','HANDLED') NOT NULL DEFAULT 'OPEN',
  `first_seen`  DATETIME      NOT NULL,
  `last_seen`   DATETIME      NOT NULL,
  `created_at`  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_fingerprint` (`fingerprint`),
  KEY `idx_status` (`status`,`last_seen`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='系统报错记录';

-- ── 字典种子(存量库幂等:仅当该类别为空时插入,避免覆盖用户自建) ──
INSERT INTO sys_dict (type,label,value,sort)
SELECT * FROM (SELECT 'currency' t,'USD' l,'7.10' v,1 s UNION SELECT 'currency','EUR','7.80',2 UNION SELECT 'currency','GBP','9.00',3 UNION SELECT 'currency','JPY','0.048',4 UNION SELECT 'currency','CNY','1',5) x
WHERE NOT EXISTS (SELECT 1 FROM sys_dict WHERE type='currency');
INSERT INTO sys_dict (type,label,sort)
SELECT * FROM (SELECT 'trade_country' t,'美国' l,1 s UNION SELECT 'trade_country','英国',2 UNION SELECT 'trade_country','德国',3 UNION SELECT 'trade_country','日本',4 UNION SELECT 'trade_country','法国',5) x
WHERE NOT EXISTS (SELECT 1 FROM sys_dict WHERE type='trade_country');
INSERT INTO sys_dict (type,label,sort)
SELECT * FROM (SELECT 'price_terms' t,'FOB 上海' l,1 s UNION SELECT 'price_terms','FOB 宁波',2 UNION SELECT 'price_terms','CIF',3 UNION SELECT 'price_terms','CFR',4) x
WHERE NOT EXISTS (SELECT 1 FROM sys_dict WHERE type='price_terms');
INSERT INTO sys_dict (type,label,sort)
SELECT * FROM (SELECT 'settlement_method' t,'T/T 30天' l,1 s UNION SELECT 'settlement_method','T/T 45天',2 UNION SELECT 'settlement_method','T/T 60天',3 UNION SELECT 'settlement_method','L/C at sight',4) x
WHERE NOT EXISTS (SELECT 1 FROM sys_dict WHERE type='settlement_method');
INSERT INTO sys_dict (type,label,sort)
SELECT * FROM (SELECT 'customer_source' t,'展会' l,1 s UNION SELECT 'customer_source','老客户介绍',2 UNION SELECT 'customer_source','网络开发',3 UNION SELECT 'customer_source','主动来询',4) x
WHERE NOT EXISTS (SELECT 1 FROM sys_dict WHERE type='customer_source');
INSERT INTO sys_dict (type,label,sort)
SELECT * FROM (SELECT 'cooperation_level' t,'战略客户' l,1 s UNION SELECT 'cooperation_level','重点客户',2 UNION SELECT 'cooperation_level','普通客户',3 UNION SELECT 'cooperation_level','新客户',4) x
WHERE NOT EXISTS (SELECT 1 FROM sys_dict WHERE type='cooperation_level');
INSERT INTO sys_dict (type,label,sort)
SELECT * FROM (SELECT 'department' t,'外贸部' l,1 s UNION SELECT 'department','采购部',2 UNION SELECT 'department','财务部',3 UNION SELECT 'department','生产部',4) x
WHERE NOT EXISTS (SELECT 1 FROM sys_dict WHERE type='department');
INSERT INTO sys_dict (type,label,sort)
SELECT * FROM (SELECT 'title' t,'经理' l,1 s UNION SELECT 'title','主管',2 UNION SELECT 'title','跟单员',3 UNION SELECT 'title','业务员',4) x
WHERE NOT EXISTS (SELECT 1 FROM sys_dict WHERE type='title');

-- ── 存量数据修复(2026-07-20,H1 配套):对账单批次占用回填,幂等 ─────────────
-- 背景:H1 修复前内部创建的对账单只写 reconciliation_shipment 明细、从不占用
-- contract_shipment.reconcile_id——既堵不死「同批次重复对账」,又被后加的占用检查
-- 误判为「整单退回」卡死提交。此处随发版幂等回填:
-- ① 清理指向已软删/不存在对账单的陈旧占用;
-- ② 按对账单 id 升序(先到先得)让未删、非整单退回留痕(review_remark 为空)的
--    批次型对账单占用其空闲明细批次;已被其他单占用的批次跳过(保留给人工核对);
-- 整单退回留痕单(DRAFT 且有 review_remark)按产品设计不再占用批次。
-- 代码侧同步兜底:submit/confirm 对存量单事务内自愈占用
-- (reconciliation.service.ts ensureBatchesHeld),两口径保持一致。
DROP PROCEDURE IF EXISTS _i9_backfill_reconcile_hold;
DELIMITER $$
CREATE PROCEDURE _i9_backfill_reconcile_hold()
BEGIN
  DECLARE done INT DEFAULT 0;
  DECLARE v_rid BIGINT;
  DECLARE cur CURSOR FOR
    SELECT DISTINCT r.id
      FROM reconciliation r
      JOIN reconciliation_shipment rs ON rs.reconcile_id = r.id
     WHERE r.deleted = 0 AND (r.review_remark IS NULL OR r.review_remark = '')
     ORDER BY r.id;
  DECLARE CONTINUE HANDLER FOR NOT FOUND SET done = 1;
  -- ① 陈旧占用:占用方对账单已软删或不存在 → 释放,允许被回填重占
  UPDATE contract_shipment cs
    LEFT JOIN reconciliation r ON r.id = cs.reconcile_id AND r.deleted = 0
     SET cs.reconcile_id = NULL
   WHERE cs.reconcile_id IS NOT NULL AND r.id IS NULL;
  -- ② 逐单回填:仅空闲批次(reconcile_id IS NULL),单号小者优先,重复执行为 no-op
  OPEN cur;
  read_loop: LOOP
    FETCH cur INTO v_rid;
    IF done THEN LEAVE read_loop; END IF;
    UPDATE contract_shipment cs
      JOIN reconciliation_shipment rs ON rs.shipment_id = cs.id AND rs.reconcile_id = v_rid
       SET cs.reconcile_id = v_rid
     WHERE cs.reconcile_id IS NULL;
  END LOOP;
  CLOSE cur;
END$$
DELIMITER ;
CALL _i9_backfill_reconcile_hold();
DROP PROCEDURE IF EXISTS _i9_backfill_reconcile_hold;

-- ── 付款申请明细行回填(2026-10 一期 #157,幂等):存量每张申请补一行,行金额=单头金额 ─────────────
-- 已有行的申请不动(NOT EXISTS);发票留在单头(整单发票),不复制到行上,免得同一张票出现两处。
-- 行状态按单头映射:草稿/待审批/已驳回原样,已批准/已付款→行已批准。待审批单头的 pending_line_count 补成其待审批行数。
INSERT INTO payment_request_line
  (pr_id, line_no, line_type, reconcile_id, expense_name, style_no, amount, line_status,
   created_by, approved_by, approved_at, deleted, created_at)
SELECT pr.id, 1,
       CASE WHEN pr.reconcile_id IS NOT NULL THEN 'RECONCILE'
            WHEN pr.type = 'CONTRACT' THEN 'CONTRACT' ELSE 'EXPENSE' END,
       pr.reconcile_id,
       CASE WHEN pr.type = 'NO_CONTRACT' THEN LEFT(NULLIF(TRIM(pr.description), ''), 200) ELSE NULL END,
       pr.related_style_no, pr.amount,
       CASE pr.approval_status WHEN 'DRAFT' THEN 'DRAFT' WHEN 'PENDING' THEN 'PENDING'
            WHEN 'REJECTED' THEN 'REJECTED' ELSE 'APPROVED' END,
       pr.created_by, pr.approved_by, pr.approved_at, pr.deleted, pr.created_at
  FROM payment_request pr
 WHERE NOT EXISTS (SELECT 1 FROM payment_request_line l WHERE l.pr_id = pr.id);
UPDATE payment_request pr
   SET pr.pending_line_count = (SELECT COUNT(*) FROM payment_request_line l
                                 WHERE l.pr_id = pr.id AND l.deleted = 0 AND l.line_status = 'PENDING')
 WHERE pr.approval_status = 'PENDING' AND pr.pending_line_count = 0;

-- ── 预付款涉及合同回填(2026-10 二期 #135,幂等):已挂合同的预付补一条对应关系 ─────────────
INSERT IGNORE INTO prepayment_contract (prepayment_id, contract_id, created_at)
SELECT p.id, p.contract_id, p.created_at FROM prepayment p WHERE p.contract_id IS NOT NULL;

-- ── 出口发票客户回填(2026-10 #76 第四期 E,幂等):没填客户的发票，款项行订单只属于一家客户时带出 ─────────────
UPDATE export_invoice e
  JOIN (SELECT i.invoice_id, MIN(o.customer_id) AS cid, COUNT(DISTINCT o.customer_id) AS n
          FROM export_invoice_item i JOIN order_main o ON o.id = i.order_id
         GROUP BY i.invoice_id) x ON x.invoice_id = e.id
   SET e.customer_id = x.cid
 WHERE e.customer_id IS NULL AND x.n = 1;

-- ── 订单已结清回填(2026-10 #76 第四期 F,幂等):与 order-settled.ts 同口径——
--    挂在订单上的出口发票(未删)张张收齐、结算单(未删)全部已确认,两样都至少一张;只补没打过的
UPDATE order_main o
   SET o.settled_at = NOW()
 WHERE o.settled_at IS NULL AND o.deleted = 0
   AND EXISTS (SELECT 1 FROM export_invoice_item i JOIN export_invoice e ON e.id = i.invoice_id AND e.deleted = 0
                WHERE i.order_id = o.id)
   AND NOT EXISTS (SELECT 1 FROM export_invoice_item i JOIN export_invoice e ON e.id = i.invoice_id AND e.deleted = 0
                    WHERE i.order_id = o.id
                      AND COALESCE((SELECT SUM(r.amount) FROM invoice_receipt r WHERE r.invoice_id = e.id), 0)
                        + COALESCE((SELECT SUM(f.amount) FROM invoice_receipt_fee f WHERE f.invoice_id=e.id AND f.status='CONFIRMED' AND f.payer='COMPANY'), 0) < e.total_amount - 0.01)
   AND EXISTS (SELECT 1 FROM settlement s WHERE s.order_id = o.id AND s.deleted = 0)
   AND NOT EXISTS (SELECT 1 FROM settlement s WHERE s.order_id = o.id AND s.deleted = 0 AND s.status <> 'CONFIRMED');

-- ── #178 对账两级审批存量迁移(2026-11-04 老板拍板,幂等):原「待复核」PENDING 现在的含义是「待业务复核」。
--    供应商门户发起的(说明以「供应商门户发起」开头)留在待业务复核，由归属业务员复核；
--    后台业务自建并已提交的视为业务已复核，转「待主管审批」，复核人记建单人。
--    只动 reviewed_at 为空的：主管「退回业务」的单 reviewed_at 留着，下次发版不会被再翻回去；
--    新代码下后台单提交即进待主管审批，不会再有 reviewed_at 为空的后台 PENDING
--    【前缀用 UNHEX 写，别写中文字面量】deploy.sh 用 docker exec mysql 灌这个文件、没带 --default-character-set，
--    客户端是 latin1，中文字面量被读成乱码、一行都匹配不上——11-04 首次发版就因此把 9 张门户单全迁成了待主管审批。
--    E4BE9B…B5B7 = 「供应商门户发起」的 UTF-8 字节
UPDATE reconciliation
   SET status = 'REVIEWED', reviewed_by = created_by, reviewed_at = NOW()
 WHERE status = 'PENDING' AND reviewed_at IS NULL AND deleted = 0
   AND (description IS NULL
        OR description NOT LIKE CONCAT(CONVERT(UNHEX('E4BE9BE5BA94E59586E997A8E688B7E58F91E8B5B7') USING utf8mb4), '%'));


CREATE OR REPLACE SQL SECURITY INVOKER VIEW company_document_source (kind, doc_id, source_kind, source_id) AS
SELECT 'quotation',id,'sample_garment',sample_id FROM quotation WHERE sample_id IS NOT NULL
UNION ALL SELECT 'order_main',id,'quotation',quote_id FROM order_main WHERE quote_id IS NOT NULL
UNION ALL SELECT 'contract',id,'contract',parent_id FROM contract WHERE parent_id IS NOT NULL
UNION ALL SELECT 'contract',id,'order_main',order_id FROM contract WHERE order_id IS NOT NULL
UNION ALL SELECT 'contract',m.contract_id,'order_main',o.order_id FROM contract_material m JOIN order_material o ON o.id=m.order_material_id
UNION ALL SELECT 'reconciliation',id,'contract',contract_id FROM reconciliation WHERE contract_id IS NOT NULL
UNION ALL SELECT 'reconciliation',reconcile_id,'contract',contract_id FROM reconciliation_shipment WHERE contract_id IS NOT NULL
UNION ALL SELECT 'reconciliation',r.reconcile_id,'contract',s.contract_id FROM reconciliation_shipment r JOIN contract_shipment s ON s.id=r.shipment_id
UNION ALL SELECT 'reconciliation',reconcile_id,'sample_garment',sample_id FROM reconciliation_labor_item
UNION ALL SELECT 'prepayment',id,'contract',contract_id FROM prepayment WHERE contract_id IS NOT NULL
UNION ALL SELECT 'prepayment',prepayment_id,'contract',contract_id FROM prepayment_contract
UNION ALL SELECT 'payment_request',id,'contract',contract_id FROM payment_request WHERE contract_id IS NOT NULL
UNION ALL SELECT 'payment_request',id,'reconciliation',reconcile_id FROM payment_request WHERE reconcile_id IS NOT NULL
UNION ALL SELECT 'payment_request',pr_id,'reconciliation',reconcile_id FROM payment_request_line WHERE deleted=0 AND reconcile_id IS NOT NULL
UNION ALL SELECT 'settlement',id,'order_main',order_id FROM settlement WHERE order_id IS NOT NULL
UNION ALL SELECT 'export_invoice',invoice_id,'order_main',order_id FROM export_invoice_item WHERE order_id IS NOT NULL
UNION ALL SELECT 'customs_doc',doc_id,'order_main',order_id FROM customs_doc_order;

CREATE OR REPLACE SQL SECURITY INVOKER VIEW company_document_owner (kind, doc_id, company_id) AS
SELECT 'sample_garment',id,company_id FROM sample_garment WHERE deleted=0
UNION ALL SELECT 'quotation',id,company_id FROM quotation WHERE deleted=0
UNION ALL SELECT 'order_main',id,company_id FROM order_main WHERE deleted=0
UNION ALL SELECT 'contract',id,company_id FROM contract WHERE deleted=0
UNION ALL SELECT 'reconciliation',id,company_id FROM reconciliation WHERE deleted=0
UNION ALL SELECT 'payment_request',id,company_id FROM payment_request WHERE deleted=0
UNION ALL SELECT 'prepayment',id,company_id FROM prepayment
UNION ALL SELECT 'settlement',id,company_id FROM settlement WHERE deleted=0
UNION ALL SELECT 'export_invoice',id,company_id FROM export_invoice WHERE deleted=0
UNION ALL SELECT 'customs_doc',id,company_id FROM customs_doc WHERE deleted=0;

-- #188 一次性归类。依据来自原签章或支付单据核对快照；须同时匹配公司档案、原单与凭证指纹。
-- 快照不包含供应商名称、账户或文件地址。重新发版不覆盖经办人的选择。
DROP TEMPORARY TABLE IF EXISTS _i9_reviewed_owner;
CREATE TEMPORARY TABLE _i9_reviewed_owner(kind VARCHAR(20),doc_id BIGINT, fingerprint CHAR(64), action VARCHAR(24), company_id BIGINT, old_company BIGINT, PRIMARY KEY(kind,doc_id));
INSERT INTO _i9_reviewed_owner VALUES
('contract',29,'f33a77d1c2d09949c341f13d9beeae1a169e94de76b4eed27cf30dfd13986a1f','CHECK_TITLE',0,1),
('contract',30,'8912517e65a09fd023f06951cc32c450da6c9b7e1f1d94c762f214c8dd1f5519','CHECK_TITLE',0,1),
('contract',185,'5a1e2ed52abd0ee0cf14913229a0a908fc9f16c22c3eebcaafdc2c857f3bb83b','SIGNED',1,0),
('contract',241,'b777c7ddeae28504a023b45e9c5e24b67b36a0fb3d1ad67b3d453499ee0df2b9','SIGNED',1,0),
('contract',389,'58b357f19ae2c76ce49a290d4c61ad0d26dbe60b0e96b3cbaa061122373c3869','CHECK_TITLE',0,3),
('contract',453,'92c81b67bb9d3becbc60df70b1a1d8c3de9f79c59713b24949c9a485515542a2','CHECK_TITLE',0,3),
('payment_request',11,'ad351d6a67a0c426befd3eb92743de946e944196f42f82e978e8e4c31e0b5e6f','VOUCHER',1,0),
('payment_request',12,'ca0331712d3b39fa56eebe9edf6f1ff97c80f7212fc71932c3ca7034cf500f26','VOUCHER',1,0),
('payment_request',14,'5b8584d1e714f60649e6a2209c6063b45dcaca4ce1aeffc0b0b406f208766c28','VOUCHER',1,0),
('payment_request',27,'8318c8c3f6d33bf470092b319b3aabf3899dd07e2a1ecca7533f338029126c10','INVOICE',1,0),
('payment_request',29,'daeb52467307f3fa5d899244f86121d328784c2627d7e80f36785c358f4b4eb4','VOUCHER',1,0),
('payment_request',31,'3a36d087e87d44fd2fd24f256578209c771525135376889e5990c84874b62d3c','VOUCHER',1,0),
('payment_request',33,'dfb0ac119dfed465968e18249b70915ec4372f7d9c15ace0d02188b7fd97d9aa','INVOICE',1,0),
('payment_request',34,'382e65e498e6156a391298c3b330006466dd9c5690f486725c839e191e639ab8','VOUCHER',1,0),
('payment_request',35,'c1e3db374d51462aca089f0bc409798a50dcd8e360f167fc4bbab50eead58ddd','VOUCHER',1,0),
('payment_request',37,'a8c13615e673e8225c528c4213fbcf2107f1539aa5a30dd48a9c067850244924','CHECK_RECEIPT',0,0),
('payment_request',39,'9eecb944ea2604d6f9434dc0f897b66a29b0aae29c9c6b6f21d1d06f15f1c00c','VOUCHER',1,0),
('payment_request',41,'7b314233fdedadaf7c8c036f2323817f5e2cddc605a03b715589f619a0e25a1b','VOUCHER',1,0),
('payment_request',44,'2568f9c78a4ae635e2b545deed62194010ecfe04321208bba9ba6ffa0b0003b6','CHECK_RECEIPT',0,0),
('payment_request',45,'52f0f107fa954a1565a16c8a81aa1c018fa607e210a65c7c734c2de20d00e241','VOUCHER',1,0),
('payment_request',46,'d1797b8f828de774a52f161189fa0af7682a96c42c0e491a7767886c884ee1cc','VOUCHER',1,0),
('payment_request',47,'9baf80b508d3ddf752539bb504c8b64af79886eb8b6831914b7ef12fd6d2598e','VOUCHER',1,0),
('payment_request',49,'4b0670981cc85ce407461f3b75a95d3aefaf2581b67d8ab99aa554e35caafc3a','INVOICE',1,0),
('payment_request',50,'80f4bcdf395058e8a10a7e6525016312c7733868764b0997faa2274905bb84b1','VOUCHER',1,0),
('payment_request',51,'01fb80a84ff140c034e1abda2d7a980672d795be9c083d33132f810a3e45da5e','VOUCHER',1,0),
('payment_request',52,'27be7be61b720dd1f4236494f5cae9b2578876d2ebf01cda5c294997c9118543','VOUCHER',1,0),
('payment_request',55,'1887f9fa76d49325c251f79ee2ff16815f2da23f781830e41643565d8ff80a7c','INVOICE',1,0),
('payment_request',60,'8dd026c9e705dbaf644f1ef815fcacb9b091be19ea7c0c8d929b065c654d3ffb','VOUCHER',1,0),
('payment_request',64,'b3d31669f792882ccfa5c59b1aa7b15dd7dbe4b2d15e8b89a3178d0dfaa92ec0','VOUCHER',1,0),
('payment_request',66,'262ef7f5b7133ab2585999f1f83aa157e7ba9c44dc5c5ab138fa1a59ffe8f5c9','INVOICE',1,0),
('payment_request',69,'ec0846fe6382d1b6739430187c734fba9f576e2c32255cda97a946c66a530976','VOUCHER',1,0),
('payment_request',72,'3d89e918a3c47a14c291030a0125d295b2ddb2b385851ebb0b17ee3694f644e2','VOUCHER',1,0),
('payment_request',73,'f05e0de29574ed55d534b82e2ed1bcfaef66cf61b40e505b374444d01750614f','VOUCHER',1,0),
('payment_request',75,'cf736d2d7c1cbe779cd4b8489d8a8ae9c0dd5c440faa14f4565a8c47bc3bb72e','VOUCHER',1,0),
('payment_request',77,'83bb15ad3d377f40c086669ed4642299f82c47689705093ae655551ff459eabe','VOUCHER',1,0),
('payment_request',78,'6d070aedeb7ee1933f7906eaed3bea7852bbaba29260069475acef62e2dbe70d','VOUCHER',1,0),
('payment_request',84,'7c61108d0a44af11ff8bd715c3475e257d0d5dbdcff55183f0c1ce95c47e3ce2','INVOICE',1,0),
('payment_request',85,'244a40839f1d04e7477641b26c23732a4be5029283170767165b9d52e967f94d','INVOICE',1,0),
('payment_request',86,'b726cb74176ba1baacc85cc92470ad543d736e602a597aec96d6a4fceaf236e8','VOUCHER',1,0),
('payment_request',87,'213608236ca0243d2eb87bbf7a5386be21ba88c79941c78e88e226a9d252bffa','VOUCHER',1,0),
('payment_request',88,'ee35bb36580c5c7d61ca5809edcf5ae88ece4da83c99885dbcb16ad2703e2dc4','INVOICE',1,0),
('payment_request',99,'641e2070ede9ff11001e0c3205a6c7cace848aba7be988fff38156a4ba8d73c9','INVOICE',3,0),
('prepayment',4,'5818188f8160e22637a6aa97a3cffcea6993a20d7e151164e514303fc6a8660a','VOUCHER',1,0),
('prepayment',5,'9d893804815f3b980c3eb5f798aaec1462e98f18838b9001ae4b2ccafd8b6b48','VOUCHER',1,0),
('prepayment',6,'caf509f33b059e980d474c48ac4a22a7ac501a8f465f3da718856a96a0683417','VOUCHER',1,0),
('prepayment',7,'adb5636f8a3107c95008b5f90c9d24e9efd2ea4af3cda2d53813076bd2a06365','VOUCHER',1,0),
('prepayment',8,'55bbec6c6e69233438731404ad15fe2ffd66321276d270d98260c5a27008ab5f','VOUCHER',1,0),
('prepayment',10,'1d966aae93b95f828b9adddab0d146a785fcd79742170b1a7e6e0df034c639e4','VOUCHER',1,0),
('prepayment',12,'80780ac9b20eff864dc33eca86fc1c97ca1ae7e5cdaf9e2656765ef044128ff6','VOUCHER',1,0),
('prepayment',13,'e0309288c0fcbf130e24386a5d6da972f40073b155150901c8f5e29928fb42b7','VOUCHER',1,0),
('prepayment',17,'7d422d71f74168f93da88da31f571e9a5026e81b130554737144be7994fd348d','VOUCHER',1,0),
('prepayment',18,'38a0e623f9aa10e3eaea596e715be4bb701da3d8071aaaa8dd2396e2ea4f698f','VOUCHER',1,0),
('prepayment',19,'c14d6fda80aea829752d116066f0d67f0cb102fa23380ec3d3765ab8bb232af7','VOUCHER',1,0),
('prepayment',21,'0d92d39a7c779cb7faa457451fbbc0e69a2986ced77b22582a1ebefa0f45ef16','VOUCHER',1,0),
('prepayment',22,'cd31ca3a9a2777cf063bb8dc72e959d9c57b87f29069ee00f7a1c10a54cfa42c','VOUCHER',1,0),
('prepayment',23,'65c26f03ac9fff3a1bc00befdda48e2a9925018f14a7a56c3cd706048550b4f2','VOUCHER',1,0),
('prepayment',24,'bdba96d7c78e17fb754c3142d79b94b06e83f3ea6595cf3dd0a8ba5b3abc7863','CHECK_RECEIPT',0,0),
('prepayment',25,'bb81eeabfbd82781b3b82e36a1a7528f8367f5191c68109b2c1b53714e76cd52','VOUCHER',1,0),
('prepayment',26,'4c7cc13cf0a74e3dcad60d65a2dbdd08b8c4b530f1b54d11cf7fdcbc7a6b86f1','VOUCHER',1,0),
('prepayment',27,'bb86982204fb732a121c73ae8b531b61e6213a399c5d7317c0ad67026e64cb00','VOUCHER',1,0),
('prepayment',30,'fbb79712871fc0ceef2dfbf6923742f563a1d4fc6c814e6713f595569fabf40d','VOUCHER',1,0),
('prepayment',31,'344a61af2789dd33bec90e85d8a46cc89f4e6e9cec96c905a3d389d5fd4e3751','CHECK_RECEIPT',0,0),
('prepayment',32,'c17d5e03defe14e191e30a033c9c184620e9696cb0113d74be145c50dd9bd476','VOUCHER',1,0),
('prepayment',34,'270f663bad9d9bb977e4f2111121e290e4a936930ae923163227e0c67eb8d619','CHECK_RECEIPT',0,0),
('prepayment',37,'464ed6b92b0ba975b909e875d4f101d869bf42aeb50035651cbb53ed039ab785','CHECK_RECEIPT',0,0),
('prepayment',38,'a7872f03a172ccc7acb5ebfebec402764d214c957dcaad6f31da558e3c913403','VOUCHER',1,0),
('prepayment',39,'6ee5b9e8dbe9531009cad2e13df4d56c3613b0b8f2159c6f941fa82ad7617f9e','CHECK_RECEIPT',0,0),
('prepayment',40,'fb727aa5fb2059107da67c962fa434023371c0ded87f5ce580a4533daf9c5602','VOUCHER',1,0),
('prepayment',41,'9af45e626942c39a4c3a51636dbb16086b1a101c5caba23f7024249783fa47ec','VOUCHER',1,0),
('prepayment',42,'3eee7a33eb874c39eaa72d20260844f5c2ecf110331457d312a1099420fc393b','VOUCHER',1,0),
('prepayment',43,'4da8ca13c1dd85e93f2209d8323ae4ea9214b804c9b1a2ef9256173cf5a74748','CHECK_RECEIPT',0,0),
('prepayment',44,'863e42c764b848057f1bc3177ba03572ee4ec60ae157fc741c9012c2e0255569','VOUCHER',1,0),
('prepayment',48,'3e32518ef0899d0c21aaa4e0bda67acff107819a2f34e9f5f4bdae90bf38c1dc','VOUCHER',1,0),
('prepayment',50,'b3d43363e7023bd635c8db10007c49dfd2eb5ed87014e75a53d371d6656723c2','VOUCHER',1,0),
('prepayment',53,'40cb68e5696e823da08f26faa02f46f1dbeb62ef2330c0c260f75162229d0907','CHECK_RECEIPT',0,0),
('prepayment',55,'3d532c03f72e9a9af271a3d244381ab2f4ffa06a62fc6708d467fd031affe5f2','VOUCHER',1,0),
('prepayment',58,'d2b83972bac2b56b3c778d9ee99ad8ed7cbebd68a8a99d40c60bf3e5b3eda737','VOUCHER',1,0),
('prepayment',59,'eb4bc635a639a3002f88af423f8b6315a0149c1c3709596cd7933df4c7798a84','VOUCHER',1,0),
('prepayment',61,'ceb6646f83e21d17d0b303036141dcc57d482cfb322265b384e3807d345e0369','VOUCHER',1,0),
('prepayment',62,'1dce6ff5edccec089ee5760bc666556842e7c8c6e932ec6630556c9ff4002d50','VOUCHER',1,0),
('prepayment',63,'a364ccdd4f224616de5a5f641c36367930b7970c13028e60684fb85784a873f6','VOUCHER',1,0),
('prepayment',65,'446b7aed20291a5f52d3c4e058663ac4d5468e65a06db3d849c5fc99095478bb','VOUCHER',1,0),
('prepayment',67,'01b73a2f298c876f64823c0d0b3803a0407d9221c5ced9c41e021ef8d5ca7f90','VOUCHER',1,0),
('prepayment',70,'3db82ff986c0e019d7bfdc2c04402de409a6f6e486f723badf9c28e2a220067e','VOUCHER',1,0),
('prepayment',71,'d89e1801034ff2c1847e133498a9aeb4aea5e9ae93f3c4cda7d16fafab87030b','VOUCHER',1,0),
('prepayment',72,'86daabcef991e72ed1f87d57ba478ff4c664499a1e62e9e540c4df77e9b5c9d1','VOUCHER',1,0),
('prepayment',73,'5e474ead905afd5e637ce91dae3117342f450cdf81e2f7b110cd6c0658694478','CHECK_RECEIPT',0,0),
('prepayment',75,'f656456285392503182ea02f5e620ca15725894eec7530d395315c0373118709','VOUCHER',1,0),
('prepayment',76,'ec35c4563cce6c2b6123d2475a82d3e0b4928b582c6244d0a028da2c2901c2b3','VOUCHER',1,0),
('prepayment',77,'69e2f26766e1ad5919ecf5cc121b32fc886ccf6316506db95ed1d99ea8ed2403','VOUCHER',1,0),
('prepayment',78,'57cfab89ce98599dbfeabb2a0660524991ac561714e125013ae37175ea39b353','VOUCHER',1,0),
('prepayment',79,'caa29b34d462a1da7f4dfda31bbbee66d927519874ee0fd16a583f74c115a2d5','VOUCHER',1,0),
('prepayment',80,'476b1375c7f6d5df02b10f85d05c0d9b68c474b68dbcd02a06958c822e58e7b8','VOUCHER',1,0),
('prepayment',84,'20d8e257f86bdb1a24c5d28e9f2ab306b311573dfb4147cce3441f93e96b276f','VOUCHER',1,0),
('prepayment',86,'b93020c58344c1cbf1b0d443d5b0ee9154696e12a6e479d211078519f921e931','VOUCHER',1,0),
('prepayment',87,'d35149e30daa8420cb741b5948254c7496c7f3636cff9e6d7b1be47886b31bad','CHECK_RECEIPT',0,0),
('prepayment',88,'07f908fc6549136287c291f773b00c989fbfda1dfee0ca905a920ea9df9a2c1b','VOUCHER',1,0),
('prepayment',89,'fdcf44b00651d664fa10cab4c457dbccce0f41ce3df62e896af901134c3572ba','VOUCHER',1,0),
('prepayment',91,'19b57f9804f8b010da61c239c95a4f8f30fe3f8ceb0ccca86c4ffdd8f830a039','VOUCHER',1,0),
('prepayment',94,'83f9fb6906c8767601c2e88187d30ae76d2051ff62dd1a88a190343eaeb3b8c4','VOUCHER',1,0),
('prepayment',95,'fb0266fd9cb813eccbea9ea905c537a113de6e3c4e2c8174069feb1a95e98531','VOUCHER',1,0),
('prepayment',100,'ea4ee6f548cd33d4bbcf56d103ce3a7d9d43522fdf4deca7d863dd3e1e65a420','VOUCHER',1,0),
('prepayment',104,'7f40d2a38acb144fc65fc192dad0c90bd20ee8a73914667b7e2e9df52d66e233','VOUCHER',1,0),
('prepayment',106,'4aa8a74e0d825b9999889e247de87c59336d28db1c08e97c096c51c48a3a4617','VOUCHER',1,0),
('prepayment',107,'46408c7e57408ddc27f9ec5afaa3e9dc4032db9e73e696ec59b1dc19b3e60299','VOUCHER',1,0),
('prepayment',108,'814ed4ed2bf9eeb3214d531f6510b966804202d0652b2c97fc2a669e738ed798','VOUCHER',1,0),
('prepayment',109,'f46e937eb23a4dd35759e7a5b332319d42e665183d79b828787069a79e554626','VOUCHER',1,0),
('prepayment',110,'cd0c4bd3b883858c1b082ad0dc5073857e4594c7e7503ad8a6385dda05e2c591','VOUCHER',1,0),
('prepayment',115,'c4a149430cfaa2d4903d5bf137315892bc5bcf6334e3818e014beb6c15a290b2','VOUCHER',1,0);

SET @i9_saved_concat_len = @@SESSION.group_concat_max_len;
SET SESSION group_concat_max_len = 1048576;
START TRANSACTION;
INSERT IGNORE INTO sys_config(cfg_key,cfg_value) VALUES ('company_scope_v1_backfill','done');
SET @i9_first_owner_upgrade = ROW_COUNT();
SET @i9_review_installation = EXISTS (SELECT 1 FROM company_profile WHERE id=1 AND deleted=0 AND SHA2(name,256)='a424527a731fb5ba8adcaa1e81081dc0366be7f580738130d1d072576c1f2e21') AND EXISTS (SELECT 1 FROM company_profile WHERE id=3 AND deleted=0 AND SHA2(name,256)='bc9a05fa44cdf04e32c037bc1a5b20a8885d775868d58bd56968578c3876c873');

INSERT INTO change_log(biz_type,biz_id,field,old_value,new_value)
SELECT UPPER(r.kind),d.id,IF(r.action LIKE 'CHECK_%','company_review_pending','company_review_evidence'),
       d.company_id,CONCAT(r.action,':',r.company_id)
FROM _i9_reviewed_owner r JOIN contract d ON d.id=r.doc_id
WHERE @i9_first_owner_upgrade=1 AND @i9_review_installation AND r.kind='contract' AND d.deleted=0
  AND COALESCE(d.company_id,0)=r.old_company AND r.fingerprint=SHA2(CONCAT_WS('|',d.id,d.contract_no,d.factory_id,CAST(d.total_amount AS CHAR),d.stamp_paper_url),256);

UPDATE contract d JOIN _i9_reviewed_owner r ON r.kind='contract' AND r.doc_id=d.id
JOIN change_log l ON BINARY l.biz_type=UPPER(r.kind) AND l.biz_id=d.id
 AND l.field IN ('company_review_pending','company_review_evidence') AND BINARY l.new_value=CONCAT(r.action,':',r.company_id)
SET d.company_id=NULLIF(r.company_id,0), d.updated_at=d.updated_at
WHERE @i9_first_owner_upgrade=1 AND @i9_review_installation;

INSERT INTO change_log(biz_type,biz_id,field,old_value,new_value)
SELECT UPPER(r.kind),d.id,IF(r.action LIKE 'CHECK_%','company_review_pending','company_review_evidence'),
       d.company_id,CONCAT(r.action,':',r.company_id)
FROM _i9_reviewed_owner r JOIN prepayment d ON d.id=r.doc_id
WHERE @i9_first_owner_upgrade=1 AND @i9_review_installation AND r.kind='prepayment'
  AND COALESCE(d.company_id,0)=r.old_company AND r.fingerprint=SHA2(CONCAT_WS('|',d.id,d.factory_id,CAST(d.amount AS CHAR),d.pay_date,COALESCE(d.contract_id,0),COALESCE(d.slip_url,''),COALESCE(d.statement_url,''),COALESCE(d.invoice_url,''),COALESCE((SELECT GROUP_CONCAT(CONCAT_WS(':',k.contract_id,COALESCE(k.allocated_amount,'-')) ORDER BY k.contract_id) FROM prepayment_contract k WHERE k.prepayment_id=d.id),''), COALESCE((SELECT GROUP_CONCAT(SHA2(CONCAT_WS(':',k.slip_url,k.receipt_total,k.allocated_amount),256) ORDER BY k.id) FROM prepayment_slip_revision k WHERE k.prepayment_id=d.id),'')),256);

UPDATE prepayment d JOIN _i9_reviewed_owner r ON r.kind='prepayment' AND r.doc_id=d.id
JOIN change_log l ON BINARY l.biz_type=UPPER(r.kind) AND l.biz_id=d.id
 AND l.field IN ('company_review_pending','company_review_evidence') AND BINARY l.new_value=CONCAT(r.action,':',r.company_id)
SET d.company_id=NULLIF(r.company_id,0), d.updated_at=d.updated_at
WHERE @i9_first_owner_upgrade=1 AND @i9_review_installation;

INSERT INTO change_log(biz_type,biz_id,field,old_value,new_value)
SELECT UPPER(r.kind),d.id,IF(r.action LIKE 'CHECK_%','company_review_pending','company_review_evidence'),
       d.company_id,CONCAT(r.action,':',r.company_id)
FROM _i9_reviewed_owner r JOIN payment_request d ON d.id=r.doc_id
WHERE @i9_first_owner_upgrade=1 AND @i9_review_installation AND r.kind='payment_request' AND d.deleted=0
  AND COALESCE(d.company_id,0)=r.old_company AND r.fingerprint=SHA2(CONCAT_WS('|',d.id,d.pr_no,d.factory_id,CAST(d.amount AS CHAR),COALESCE(d.contract_id,0),COALESCE(d.reconcile_id,0),COALESCE(d.slip_url,''),COALESCE(d.invoice_url,''),COALESCE((SELECT GROUP_CONCAT(SHA2(CONCAT_WS(':',k.line_no,k.reconcile_id,k.amount,k.invoice_url,k.deleted),256) ORDER BY k.id) FROM payment_request_line k WHERE k.pr_id=d.id),''), COALESCE((SELECT GROUP_CONCAT(SHA2(CONCAT_WS(':',k.amount,k.pay_date,k.slip_url),256) ORDER BY k.id) FROM payment_record k WHERE k.pr_id=d.id),'')),256);

UPDATE payment_request d JOIN _i9_reviewed_owner r ON r.kind='payment_request' AND r.doc_id=d.id
JOIN change_log l ON BINARY l.biz_type=UPPER(r.kind) AND l.biz_id=d.id
 AND l.field IN ('company_review_pending','company_review_evidence') AND BINARY l.new_value=CONCAT(r.action,':',r.company_id)
SET d.company_id=NULLIF(r.company_id,0), d.updated_at=d.updated_at
WHERE @i9_first_owner_upgrade=1 AND @i9_review_installation;

INSERT INTO change_log(biz_type,biz_id,field,old_value,new_value)
SELECT 'CONTRACT',d.id,'company_review_pending',d.company_id,'INACTIVE_COMPANY' FROM contract d
LEFT JOIN company_profile cp ON cp.id=d.company_id AND cp.deleted=0
WHERE @i9_first_owner_upgrade=1 AND d.deleted=0 AND d.company_id IS NOT NULL AND cp.id IS NULL;
UPDATE contract d LEFT JOIN company_profile cp ON cp.id=d.company_id AND cp.deleted=0
SET d.company_id=NULL,d.updated_at=d.updated_at
WHERE @i9_first_owner_upgrade=1 AND d.deleted=0 AND d.company_id IS NOT NULL AND cp.id IS NULL;

-- 历史合同以实际登记或签约原件为准，不从订单、款号、默认抬头反推。
-- 只继承所有直接来源均已明确且属于同一公司的单据。任何未知或冲突均保留待归类。

DROP TEMPORARY TABLE IF EXISTS _i9_unique_owner;
CREATE TEMPORARY TABLE _i9_unique_owner AS
SELECT e.doc_id, MIN(p.company_id) AS company_id
FROM company_document_source e
LEFT JOIN company_document_owner p ON p.kind=e.source_kind AND p.doc_id=e.source_id
WHERE @i9_first_owner_upgrade=1 AND e.kind='reconciliation'
GROUP BY e.doc_id HAVING COUNT(*)=COUNT(p.company_id) AND COUNT(DISTINCT p.company_id)=1;
UPDATE reconciliation d JOIN _i9_unique_owner u ON u.doc_id=d.id
LEFT JOIN change_log l ON l.biz_type=UPPER('reconciliation') AND l.biz_id=d.id AND l.field='company_review_pending'
SET d.company_id=u.company_id, d.updated_at=d.updated_at
WHERE d.company_id IS NULL AND l.id IS NULL AND d.deleted=0;

DROP TEMPORARY TABLE IF EXISTS _i9_unique_owner;
CREATE TEMPORARY TABLE _i9_unique_owner AS
SELECT e.doc_id, MIN(p.company_id) AS company_id
FROM company_document_source e
LEFT JOIN company_document_owner p ON p.kind=e.source_kind AND p.doc_id=e.source_id
WHERE @i9_first_owner_upgrade=1 AND e.kind='prepayment'
GROUP BY e.doc_id HAVING COUNT(*)=COUNT(p.company_id) AND COUNT(DISTINCT p.company_id)=1;

INSERT INTO change_log(biz_type,biz_id,field,old_value,new_value)
SELECT UPPER('prepayment'),d.id,'company_review_pending',d.company_id,'SOURCE_CONFLICT'
FROM prepayment d WHERE @i9_first_owner_upgrade=1 AND d.company_id IS NOT NULL AND EXISTS
 (SELECT 1 FROM company_document_source e JOIN company_document_owner p ON p.kind=e.source_kind AND p.doc_id=e.source_id
  WHERE e.kind='prepayment' AND e.doc_id=d.id AND p.company_id<>d.company_id);
UPDATE prepayment d JOIN change_log l ON l.biz_type=UPPER('prepayment') AND l.biz_id=d.id AND l.field='company_review_pending'
SET d.company_id=NULL,d.updated_at=d.updated_at WHERE @i9_first_owner_upgrade=1 AND l.new_value='SOURCE_CONFLICT';
UPDATE prepayment d JOIN _i9_unique_owner u ON u.doc_id=d.id
LEFT JOIN change_log l ON l.biz_type=UPPER('prepayment') AND l.biz_id=d.id AND l.field='company_review_pending'
SET d.company_id=u.company_id, d.updated_at=d.updated_at
WHERE d.company_id IS NULL AND l.id IS NULL;

DROP TEMPORARY TABLE IF EXISTS _i9_unique_owner;
CREATE TEMPORARY TABLE _i9_unique_owner AS
SELECT e.doc_id, MIN(p.company_id) AS company_id
FROM company_document_source e
LEFT JOIN company_document_owner p ON p.kind=e.source_kind AND p.doc_id=e.source_id
WHERE @i9_first_owner_upgrade=1 AND e.kind='payment_request'
GROUP BY e.doc_id HAVING COUNT(*)=COUNT(p.company_id) AND COUNT(DISTINCT p.company_id)=1;

INSERT INTO change_log(biz_type,biz_id,field,old_value,new_value)
SELECT UPPER('payment_request'),d.id,'company_review_pending',d.company_id,'SOURCE_CONFLICT'
FROM payment_request d WHERE @i9_first_owner_upgrade=1 AND d.company_id IS NOT NULL AND EXISTS
 (SELECT 1 FROM company_document_source e JOIN company_document_owner p ON p.kind=e.source_kind AND p.doc_id=e.source_id
  WHERE e.kind='payment_request' AND e.doc_id=d.id AND p.company_id<>d.company_id);
UPDATE payment_request d JOIN change_log l ON l.biz_type=UPPER('payment_request') AND l.biz_id=d.id AND l.field='company_review_pending'
SET d.company_id=NULL,d.updated_at=d.updated_at WHERE @i9_first_owner_upgrade=1 AND l.new_value='SOURCE_CONFLICT';
UPDATE payment_request d JOIN _i9_unique_owner u ON u.doc_id=d.id
LEFT JOIN change_log l ON l.biz_type=UPPER('payment_request') AND l.biz_id=d.id AND l.field='company_review_pending'
SET d.company_id=u.company_id, d.updated_at=d.updated_at
WHERE d.company_id IS NULL AND l.id IS NULL AND d.deleted=0;

DROP TEMPORARY TABLE IF EXISTS _i9_unique_owner;
CREATE TEMPORARY TABLE _i9_unique_owner AS
SELECT e.doc_id, MIN(p.company_id) AS company_id
FROM company_document_source e
LEFT JOIN company_document_owner p ON p.kind=e.source_kind AND p.doc_id=e.source_id
WHERE @i9_first_owner_upgrade=1 AND e.kind='settlement'
GROUP BY e.doc_id HAVING COUNT(*)=COUNT(p.company_id) AND COUNT(DISTINCT p.company_id)=1;
UPDATE settlement d JOIN _i9_unique_owner u ON u.doc_id=d.id
LEFT JOIN change_log l ON l.biz_type=UPPER('settlement') AND l.biz_id=d.id AND l.field='company_review_pending'
SET d.company_id=u.company_id, d.updated_at=d.updated_at
WHERE d.company_id IS NULL AND l.id IS NULL AND d.deleted=0;

DROP TEMPORARY TABLE IF EXISTS _i9_unique_owner;
CREATE TEMPORARY TABLE _i9_unique_owner AS
SELECT e.doc_id, MIN(p.company_id) AS company_id
FROM company_document_source e
LEFT JOIN company_document_owner p ON p.kind=e.source_kind AND p.doc_id=e.source_id
WHERE @i9_first_owner_upgrade=1 AND e.kind='export_invoice'
GROUP BY e.doc_id HAVING COUNT(*)=COUNT(p.company_id) AND COUNT(DISTINCT p.company_id)=1;
UPDATE export_invoice d JOIN _i9_unique_owner u ON u.doc_id=d.id
LEFT JOIN change_log l ON l.biz_type=UPPER('export_invoice') AND l.biz_id=d.id AND l.field='company_review_pending'
SET d.company_id=u.company_id, d.updated_at=d.updated_at
WHERE d.company_id IS NULL AND l.id IS NULL AND d.deleted=0;

DROP TEMPORARY TABLE IF EXISTS _i9_unique_owner;
CREATE TEMPORARY TABLE _i9_unique_owner AS
SELECT e.doc_id, MIN(p.company_id) AS company_id
FROM company_document_source e
LEFT JOIN company_document_owner p ON p.kind=e.source_kind AND p.doc_id=e.source_id
WHERE @i9_first_owner_upgrade=1 AND e.kind='customs_doc'
GROUP BY e.doc_id HAVING COUNT(*)=COUNT(p.company_id) AND COUNT(DISTINCT p.company_id)=1;
UPDATE customs_doc d JOIN _i9_unique_owner u ON u.doc_id=d.id
LEFT JOIN change_log l ON l.biz_type=UPPER('customs_doc') AND l.biz_id=d.id AND l.field='company_review_pending'
SET d.company_id=u.company_id
WHERE d.company_id IS NULL AND l.id IS NULL AND d.deleted=0;

COMMIT;
DROP TEMPORARY TABLE IF EXISTS _i9_unique_owner;
DROP TEMPORARY TABLE IF EXISTS _i9_reviewed_owner;
SET SESSION group_concat_max_len = @i9_saved_concat_len;

-- #188 按工厂合同归类存量报价和订单。该次归类与业务手工归类使用相同的主体锁。
-- 此段 SQL 文件使用 UTF-8。部分安装的 mysql 客户端默认以 latin1 读取标准输入。
SET NAMES utf8mb4;
START TRANSACTION;
INSERT IGNORE INTO sys_config(cfg_key,cfg_value) VALUES ('sales_contract_owner_v1','done');
SET @i9_first_sales_classification = ROW_COUNT();
SELECT id FROM company_profile WHERE @i9_first_sales_classification=1 AND deleted=0 ORDER BY id FOR UPDATE;

-- 同一合同从表头、材料或多个材料行关联，只取一次。没有合同的订单也保留为一个未知分支。
DROP TEMPORARY TABLE IF EXISTS _i9_order_contract_owner;
CREATE TEMPORARY TABLE _i9_order_contract_owner AS
SELECT o.id, o.quote_id,
       CASE WHEN COUNT(cp.id)=COUNT(*) AND COUNT(DISTINCT cp.id)=1 THEN MIN(cp.id) END AS company_id
FROM order_main o
LEFT JOIN (
  SELECT c.order_id, c.id contract_id FROM contract c WHERE c.deleted=0 AND c.order_id IS NOT NULL
  UNION
  SELECT m.order_id, c.id FROM order_material m
  JOIN contract_material cm ON cm.order_material_id=m.id JOIN contract c ON c.id=cm.contract_id AND c.deleted=0
) links ON links.order_id=o.id
LEFT JOIN contract c ON c.id=links.contract_id
LEFT JOIN company_profile cp ON cp.id=c.company_id AND cp.deleted=0
WHERE @i9_first_sales_classification=1 AND o.deleted=0
GROUP BY o.id,o.quote_id;

-- 报价的每张有效订单都须有确定且相同的合同归属。其余报价保留空主体，供两家公司共享。
DROP TEMPORARY TABLE IF EXISTS _i9_quote_contract_owner;
CREATE TEMPORARY TABLE _i9_quote_contract_owner AS
SELECT o.quote_id AS id, MIN(o.company_id) AS company_id
FROM _i9_order_contract_owner o WHERE o.quote_id IS NOT NULL
GROUP BY o.quote_id HAVING COUNT(o.company_id)=COUNT(*) AND COUNT(DISTINCT o.company_id)=1;

INSERT INTO change_log(biz_type,biz_id,field,new_value)
SELECT 'ORDER',o.id,'company_id',CONCAT(cp.name,' · 按关联合同归类')
FROM _i9_order_contract_owner m JOIN company_profile cp ON cp.id=m.company_id
JOIN order_main o ON o.id=m.id AND o.deleted=0 AND o.company_id IS NULL;
UPDATE order_main o JOIN _i9_order_contract_owner m ON m.id=o.id
SET o.company_id=m.company_id, o.updated_at=o.updated_at
WHERE o.company_id IS NULL AND o.deleted=0 AND m.company_id IS NOT NULL;

INSERT INTO change_log(biz_type,biz_id,field,new_value)
SELECT 'QUOTE',q.id,'company_id',CONCAT(cp.name,' · 按关联订单的合同归类')
FROM _i9_quote_contract_owner m JOIN company_profile cp ON cp.id=m.company_id
JOIN quotation q ON q.id=m.id AND q.deleted=0 AND q.company_id IS NULL;
UPDATE quotation q JOIN _i9_quote_contract_owner m ON m.id=q.id
SET q.company_id=m.company_id, q.updated_at=q.updated_at
WHERE q.company_id IS NULL AND q.deleted=0;

-- 修复上一版使用 latin1 客户端读入 UTF-8 后的两种系统归类说明，精确匹配公司全称和原始字节。
-- 单据归属、历史日期和人工填写的说明都保留原值，重复执行不会产生新日志。
UPDATE change_log l
JOIN (SELECT 'ORDER' AS biz_type, ' · 按关联合同归类' AS suffix
      UNION ALL SELECT 'QUOTE', ' · 按关联订单的合同归类') rule ON BINARY l.biz_type=BINARY rule.biz_type
JOIN company_profile cp ON BINARY l.new_value=BINARY CONCAT(cp.name,
    CAST(CAST(rule.suffix AS BINARY) AS CHAR CHARACTER SET latin1))
SET l.new_value=CONCAT(cp.name,rule.suffix)
WHERE l.field='company_id' AND l.operator_id IS NULL;

COMMIT;
DROP TEMPORARY TABLE IF EXISTS _i9_quote_contract_owner;
DROP TEMPORARY TABLE IF EXISTS _i9_order_contract_owner;

UPDATE factory SET display_no='TCJHPG' WHERE @i9_new_display_no AND factory_no='S167' AND name='太仓锦鸿皮革有限公司' AND display_no IS NULL AND deleted=0;

-- ── 财务预设科目用途说明清理（移除需求阶段代号，幂等仅更新预设行） ─────────
UPDATE `fin_account` SET `remark` = '工资个人代扣社保' WHERE `is_preset` = 1 AND `code` = '122102' AND `remark` LIKE '%Q-05%';
UPDATE `fin_account` SET `remark` = '工资个人代扣公积金' WHERE `is_preset` = 1 AND `code` = '122103' AND `remark` LIKE '%Q-05%';
UPDATE `fin_account` SET `remark` = '工资个人代扣个税' WHERE `is_preset` = 1 AND `code` = '122104' AND `remark` LIKE '%Q-05%';
UPDATE `fin_account` SET `remark` = '国内进项税额汇总；如有进口业务可下设 2221010102 进项税额-进口' WHERE `is_preset` = 1 AND `code` = '22210101' AND `remark` LIKE '%Q-16%';
UPDATE `fin_account` SET `remark` = '核算待勾选采购进项及出口退税进项；借方余额即为尚未退税金额' WHERE `is_preset` = 1 AND `code` = '222102' AND `remark` LIKE '%方案 C%';

-- ── 清理助手 ─────────────────────────────────────────────────────
DROP PROCEDURE IF EXISTS _i9_add_col;
DROP PROCEDURE IF EXISTS _i9_modify_col;
DROP PROCEDURE IF EXISTS _i9_add_index;
DROP PROCEDURE IF EXISTS _i9_add_unique;
DROP PROCEDURE IF EXISTS _i9_sync_col;
DROP PROCEDURE IF EXISTS _i9_run_if_col;

SELECT '✓ hotfix-schema 应用完成' AS status;
