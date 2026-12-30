-- I9 服装制造管理系统 数据库 DDL
-- 字符集: utf8mb4  排序规则: utf8mb4_unicode_ci
-- 所有金额字段: DECIMAL(15,4)  时间字段: DATETIME

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

-- ============================================================
-- 系统用户（内部员工）
-- ============================================================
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

INSERT INTO `sys_dict` (`type`,`label`,`value`,`sort`) VALUES
('trade_country','美国',NULL,1),('trade_country','英国',NULL,2),('trade_country','德国',NULL,3),('trade_country','日本',NULL,4),('trade_country','法国',NULL,5),('trade_country','澳大利亚',NULL,6),('trade_country','加拿大',NULL,7),('trade_country','韩国',NULL,8),
('price_terms','FOB 上海',NULL,1),('price_terms','FOB 宁波',NULL,2),('price_terms','CIF',NULL,3),('price_terms','CFR',NULL,4),('price_terms','EXW',NULL,5),
('settlement_method','T/T 30天',NULL,1),('settlement_method','T/T 45天',NULL,2),('settlement_method','T/T 60天',NULL,3),('settlement_method','L/C at sight',NULL,4),('settlement_method','D/P',NULL,5),
('customer_source','展会',NULL,1),('customer_source','老客户介绍',NULL,2),('customer_source','网络开发',NULL,3),('customer_source','主动来询',NULL,4),
('cooperation_level','战略客户',NULL,1),('cooperation_level','重点客户',NULL,2),('cooperation_level','普通客户',NULL,3),('cooperation_level','新客户',NULL,4),
('department','外贸部',NULL,1),('department','采购部',NULL,2),('department','财务部',NULL,3),('department','生产部',NULL,4),
('title','经理',NULL,1),('title','主管',NULL,2),('title','跟单员',NULL,3),('title','业务员',NULL,4),
('currency','USD','7.10',1),('currency','EUR','7.80',2),('currency','GBP','9.00',3),('currency','JPY','0.048',4),('currency','CNY','1',5)
ON DUPLICATE KEY UPDATE `label`=`label`;

-- 默认账号（密码均为 Admin@123，bcrypt）— admin 及各角色测试账号
INSERT IGNORE INTO `sys_user` (`id`,`username`,`password`,`real_name`,`role`) VALUES
(1,'admin','$2a$10$Y.NI2Bzr5gof2tpDSJsJ8exF2z2wuzkoqShu822RgpuJlrNC/GW5i','系统管理员','ADMIN'),
(2,'business_user','$2a$10$Y.NI2Bzr5gof2tpDSJsJ8exF2z2wuzkoqShu822RgpuJlrNC/GW5i','业务测试','BUSINESS'),
(3,'finance_user','$2a$10$Y.NI2Bzr5gof2tpDSJsJ8exF2z2wuzkoqShu822RgpuJlrNC/GW5i','财务测试','FINANCE'),
(4,'pm_user','$2a$10$Y.NI2Bzr5gof2tpDSJsJ8exF2z2wuzkoqShu822RgpuJlrNC/GW5i','版师测试','PATTERNMAKER'),
(5,'supervisor_user','$2a$10$Y.NI2Bzr5gof2tpDSJsJ8exF2z2wuzkoqShu822RgpuJlrNC/GW5i','主管测试','SUPERVISOR'),
(6,'sample_user','$2a$10$Y.NI2Bzr5gof2tpDSJsJ8exF2z2wuzkoqShu822RgpuJlrNC/GW5i','打样测试','SAMPLE_MAKER');

-- ============================================================
-- 供应商门户账号
-- ============================================================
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

-- ============================================================
-- 工厂主档
-- ============================================================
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

-- 工厂·联系人明细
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

-- 门户测试用：工厂 + 供应商门户账号（账号 supplier1 / 密码 Admin@123）
INSERT IGNORE INTO `factory` (`id`,`factory_no`,`name`,`type`,`status`,`contact_name`,`contact_phone`) VALUES
(1,'S001','门户测试工厂','FABRIC',1,'张建国','13901588888');
INSERT IGNORE INTO `factory_contact` (`id`,`factory_id`,`sort_order`,`name`,`department`,`title`,`mobile`) VALUES
(1,1,0,'张建国','销售部','销售经理','13901588888');
INSERT IGNORE INTO `supplier_account` (`id`,`account`,`password`,`factory_id`,`status`) VALUES
(1,'supplier1','$2a$10$Y.NI2Bzr5gof2tpDSJsJ8exF2z2wuzkoqShu822RgpuJlrNC/GW5i',1,1);

-- ============================================================
-- 客户主档
-- ============================================================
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

-- 客户·联系人明细（10 列）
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

-- 客户·开户银行明细（7 列）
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

-- 客户·快件帐号明细（4 列）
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

-- ============================================================
-- 样衣管理
-- ============================================================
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

-- 样衣·材料明细（17 字段）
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

-- 样衣·寄样多轮跟踪（一轮打不完:多轮寄样,每轮工价合计Σ回填 sample.labor_amount 供对账）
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

-- ============================================================
-- 客户报价
-- ============================================================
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

-- 报价明细（从样衣导入，12 字段）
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

-- 费用明细（4 字段，新建自动带 6 行）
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

-- ============================================================
-- 订单管理
-- ============================================================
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

-- ============================================================
-- 合同管理
-- ============================================================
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

-- ============================================================
-- 对账单
-- ============================================================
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

-- ============================================================
-- 预付款
-- ============================================================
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

-- 每次水单更正保留原版本。历史单附件迁入明细前金额未核实。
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

-- 预付款涉及的合同（2026-10 二期，#135 daisy「申请预付款需要同时能搜不同订单号…几十款一起付」）。
-- 每份合同记录本次预付归属金额。历史合并款的空值表示尚待核实。
-- 冲抵本来就按供应商余额走。prepayment.contract_id 保留为第一张，老页面与导出照旧可读。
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

-- ============================================================
-- 付款申请
-- ============================================================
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

-- 付款申请明细行（2026-10 一期，#157 qiao「一张付款申请里反复添加」/ #135 合并付款的底座）。
-- 单头 payment_request.amount = 未驳回、未删除的行合计；首次提交/审批整单走，批准后追加的行（added_after_approval=1）单独审批。
-- 存量申请上线时每张补一行（hotfix-schema 末段回填），页面看起来与原来一样。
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

-- ============================================================
-- 结算清单
-- ============================================================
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

-- ============================================================
-- 系统配置
-- ============================================================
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

-- 初始配置
INSERT IGNORE INTO `sys_config` (`cfg_key`,`cfg_value`,`remark`) VALUES
('vat_rate',         '13',   '增值税率%（默认13%）'),
('export_refund_rate','13',  '出口退税率%'),
('vat_diff_rate',    '0',    '增值税率差%（用于退税计算）'),
('default_deposit_ratio', '30', '默认定金比例%'),
('default_mid_ratio',     '40', '默认中期款比例%'),
('default_final_ratio',   '30', '默认尾款比例%'),
('approval.quote.threshold',    '0', '报价审批阈值(人民币合计,0=不启用)'),
('approval.order.threshold',    '0', '订单审批阈值(订单金额,0=不启用)'),
('approval.contract.threshold', '0', '合同审批阈值(合同金额,0=不启用)');

-- ============================================================
-- 本司主体（我方公司，多主体+默认，供PDF抬头/合同甲方/结算收款取数）
-- ============================================================
-- #76 第四期 D：清关单据存档（箱单 / 发票 / 装柜计划三份文件 + 生成时的抬头参数快照）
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

INSERT IGNORE INTO `company_profile` (`id`,`name`,`short_name`,`is_default`) VALUES
(1, 'I9 服装制造有限公司', 'I9', 1);

-- ============================================================
-- 用户反馈 / 系统报错记录
-- ============================================================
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

-- ===== 出口退税三源自动对账（2026-12-09 Phase 1+2）=====
-- 以下 3 张表追加在 SET FOREIGN_KEY_CHECKS = 1 之前；表名/列名/索引全反引号，仅朴素 KEY / UNIQUE KEY。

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

-- ============================================================
-- 财务总账与业务核算模块（fin_* 共 20 表，无 SQL 外键，应用事务保障一致性）
-- ============================================================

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

SET FOREIGN_KEY_CHECKS = 1;

-- #188 历史归类共用的真实来源和归属索引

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
